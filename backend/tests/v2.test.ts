// V2 regression tests: live monitor at scale, gate verification expiry, own-pass refusal and administrator MFA.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createServer, type AddressInfo } from 'node:net';
import { ago, as, c as data, close, db, draft, employeeId, gate, issued, move, pass, resetLimits, setPass, verify } from './helpers.ts';
const { config } = await import('../src/config/config.ts');

after(close);
beforeEach(resetLimits);

test('the live monitor counts every active pass, not only the first 500', async () => {
  const officer = await as('security'), main = await gate('MAIN');
  const p = await issued();
  await move(p.code); // a real active pass to copy, so the copies look like the real thing
  const template = await pass(p.id);
  const base = (await data.gate_passes.find({}, { projection: { _id: 1 } }).sort({ _id: -1 }).limit(1).toArray())[0]._id + 1000;
  const now = Date.now(), copies = Array.from({ length: 620 }, (_, i) => ({ ...template, _id: base + i, passNo: `V2T${base + i}`, title: i === 7 ? 'Unique Monitor Person' : template.title, qr: [],
    returnRequired: true, returnDueAt: new Date(now + (i < 230 ? -3600_000 : 3600_000)), firstGateId: main }));
  await data.gate_passes.insertMany(copies as any[]);
  try {
    const first = await officer.ok('GET', `/gate/monitor?gateId=${main}`);
    const active = await data.gate_passes.countDocuments({ status: 'ACTIVE', firstGateId: main });
    const late = await data.gate_passes.countDocuments({ status: 'ACTIVE', firstGateId: main, returnRequired: true, returnDueAt: { $lt: new Date() } });
    assert.ok(active > 600);
    assert.equal(first.counts.all, active);
    assert.equal(first.counts.employeesOutside, await data.gate_passes.countDocuments({ status: 'ACTIVE', firstGateId: main, type: 'EMPLOYEE' }));
    assert.equal(first.counts.overdue, late);
    assert.ok(late >= 230);
    assert.equal(first.meta.total, active);
    assert.equal(first.active.length, 50, 'one page');

    // Pages do not overlap and together cover the list.
    const seen = new Set<number>();
    for (let page = 1; page <= Math.ceil(active / 100); page++) for (const r of (await officer.ok('GET', `/gate/monitor?gateId=${main}&pageSize=100&page=${page}`)).active) seen.add(r.id);
    assert.equal(seen.size, active);

    const overdue = await officer.ok('GET', `/gate/monitor?gateId=${main}&overdue=1&pageSize=100`);
    assert.equal(overdue.meta.total, late);
    assert.ok(overdue.active.every((r: any) => r.overdue));
    assert.equal(overdue.counts.all, active, 'tiles do not shrink with the list filter');

    const found = await officer.ok('GET', `/gate/monitor?gateId=${main}&q=${encodeURIComponent('unique monitor')}`);
    assert.deepEqual(found.active.map((r: any) => r.id), [base + 7]);
    const other = await officer.ok('GET', `/gate/monitor?gateId=${main}&departmentId=999999`);
    assert.equal(other.counts.all, 0);
    assert.equal(other.meta.total, 0);
  } finally {
    await data.gate_passes.deleteMany({ _id: { $gte: base, $lt: base + 620 } });
  }
});

test('a verification shows the server time and cannot be confirmed after it expires', async () => {
  const p = await issued(), officer = await as('security');
  const v = await verify(p.code);
  assert.ok(v.ok);
  assert.ok(Math.abs(new Date(v.serverTime).getTime() - Date.now()) < 5000);
  assert.equal(new Date(v.expiresAt).getTime() - new Date(v.serverTime).getTime() <= v.seconds * 1000, true);
  await data.gate_verifications.updateOne({ _id: v.verificationId }, { $set: { expiresAt: ago(1) } });
  const r = await officer.call('POST', '/gate/movements', { verificationId: v.verificationId });
  assert.equal(r.status, 410);
  assert.equal(r.error.code, 'VERIFICATION_EXPIRED');
  assert.equal(await data.gate_movements.countDocuments({ passId: p.id }), 0, 'nothing recorded');
  // A new scan works.
  await move(p.code);
  assert.equal((await pass(p.id)).status, 'ACTIVE');
});

test('a repeated confirmation returns the same movement instead of a second one', async () => {
  const p = await issued(), officer = await as('security');
  const v = await verify(p.code);
  const [a, b] = await Promise.all([officer.ok('POST', '/gate/movements', { verificationId: v.verificationId }), officer.ok('POST', '/gate/movements', { verificationId: v.verificationId })]);
  assert.equal(a.movementId, b.movementId);
  assert.equal(await data.gate_movements.countDocuments({ passId: p.id }), 1);
});

test('a security officer cannot verify or record their own pass', async () => {
  const officer = await as('security'), own = await employeeId('E1004');
  const p = await issued();
  await setPass(p.id, { 'employee.employeeId': own });
  const v = await verify(p.code);
  assert.equal(v.ok, false);
  assert.equal(v.code, 'SELF_MOVEMENT');
  // Found by number, it is also refused.
  const found = await officer.ok('GET', `/gate/lookup?by=PASS_REFERENCE&gateId=${await gate('MAIN')}&q=${(await pass(p.id)).passNo}`);
  assert.equal(found[0].allowed, false);
  assert.equal(found[0].code, 'SELF_MOVEMENT');
  // A verification made before the pass was the officer's cannot be used afterwards either.
  const q = await issued(), before = await verify(q.code);
  await setPass(q.id, { responsibleEmployeeId: own });
  const r = await officer.call('POST', '/gate/movements', { verificationId: before.verificationId });
  assert.equal(r.status, 409);
  assert.equal(r.error.code, 'SELF_MOVEMENT');
  assert.equal(await data.gate_movements.countDocuments({ passId: { $in: [p.id, q.id] } }), 0);
  // Registering a walk-in visitor at the gate is not the officer's own movement.
  const visitor = await issued('security', { type: 'VISITOR', reasonId: (await data.pass_reasons.findOne({ passType: 'VISITOR', name: 'Meeting' }))!._id, visitorName: 'Walk In', hostEmployeeId: await employeeId('E1005') });
  assert.equal((await verify(visitor.code)).ok, true);
  // Another officer records it.
  await setPass(p.id, { gateId: null });
  const relief = await as('security2'), v2 = await relief.ok('POST', '/gate/verify', { gateId: await gate('STORES'), code: p.code });
  assert.equal(v2.ok, true);
});

test('an administrator who must use multi-factor sign-in cannot turn it off', async () => {
  const admin = await as('admin');
  await data.system_settings.updateOne({ _id: 'auth.require_admin_mfa' as any }, { $set: { value: true } });
  await db.add('live_events', { topic: 'settings', at: new Date() });
  await new Promise((r) => setTimeout(r, 300));
  try {
    const r = await admin.call('POST', '/auth/mfa', { enabled: false, code: '000000' });
    assert.equal(r.status, 403);
  } finally {
    await data.system_settings.updateOne({ _id: 'auth.require_admin_mfa' as any }, { $set: { value: false } });
    await db.add('live_events', { topic: 'settings', at: new Date() });
    await new Promise((r) => setTimeout(r, 300));
  }
});

test('uploads go through the virus scanner when one is configured, and are refused while it is down', async () => {
  let answer = 'stream: OK';
  const scanner = createServer((socket) => { socket.on('data', (d: Buffer) => { if (d.subarray(-4).equals(Buffer.alloc(4))) socket.end(answer + '\0'); }); socket.on('error', () => {}); });
  await new Promise<void>((r) => scanner.listen(0, '127.0.0.1', r));
  const employee = await as('employee'), id = await draft('employee'), url = `/passes/${id}/attachments?filename=letter.pdf`, pdf = Buffer.from('%PDF-1.4 letter');
  (config as any).CLAMAV_URL = `tcp://127.0.0.1:${(scanner.address() as AddressInfo).port}`;
  try {
    assert.equal((await employee.call('POST', url, pdf)).status, 200);
    answer = 'stream: Eicar-Test-Signature FOUND';
    const infected = await employee.call('POST', url, pdf);
    assert.equal(infected.status, 422);
    assert.equal(infected.error.code, 'INFECTED');
    await new Promise((r) => scanner.close(r));
    const down = await employee.call('POST', url, pdf);
    assert.equal(down.status, 503);
    assert.equal(down.error.code, 'SCANNER_UNAVAILABLE');
    assert.equal(await data.attachments.countDocuments({ passId: id }), 1, 'only the clean file was kept');
  } finally {
    (config as any).CLAMAV_URL = '';
    scanner.close();
  }
});
