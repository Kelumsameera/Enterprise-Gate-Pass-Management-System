// V2 regression tests: live monitor at scale, gate verification expiry, own-pass refusal and administrator MFA.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createServer, type AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { ago, as, c as data, close, db, draft, employeeId, gate, inMinutes, issued, jobs, move, pass, reason, resetLimits, setPass, submitted, verify } from './helpers.ts';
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

test('a draft sent twice with the same clientKey is created once, also at the same moment', async () => {
  const u = await as('employee'), body = { type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Temporary exit'), purpose: 'Twice', startsAt: inMinutes(5), returnDueAt: inMinutes(90), clientKey: randomUUID() };
  const first = await u.ok('POST', '/passes', body), again = await u.ok('POST', '/passes', body);
  assert.equal(again.id, first.id);
  assert.equal(again.repeated, true);
  const key = randomUUID(), both = await Promise.all([u.ok('POST', '/passes', { ...body, clientKey: key }), u.ok('POST', '/passes', { ...body, clientKey: key })]);
  assert.equal(both[0].id, both[1].id);
  assert.equal(await data.gate_passes.countDocuments({ clientKey: key }), 1);
  // Another person with the same key gets their own draft.
  const other = await (await as('employee2')).ok('POST', '/passes', { ...body, clientKey: key });
  assert.notEqual(other.id, both[0].id);
});

test('a pass can be copied into a new draft by its requester only, and is checked again', async () => {
  const u = await as('employee'), p = await issued('employee', { purpose: 'Monthly bank visit' });
  const made = await u.ok('POST', `/passes/${p.id}/duplicate`);
  const copy = await pass(made.id), original = await pass(p.id);
  assert.equal(copy.status, 'DRAFT');
  assert.notEqual(copy.passNo, original.passNo);
  assert.equal(copy.purpose, 'Monthly bank visit');
  assert.equal(copy.employee.employeeId, original.employee.employeeId);
  assert.ok(copy.startsAt > new Date(), 'starts in the future');
  assert.equal(copy.returnDueAt.getTime() - copy.startsAt.getTime(), original.returnDueAt.getTime() - original.startsAt.getTime());
  assert.deepEqual(copy.approvals, []);
  assert.equal((await (await as('employee2')).call('POST', `/passes/${p.id}/duplicate`)).status, 404, 'not someone else');
  assert.equal((await u.ok('GET', `/passes/${p.id}`)).actions.duplicate, true);
  // A reason switched off since then is not copied silently.
  await data.pass_reasons.updateOne({ _id: original.reasonId }, { $set: { isActive: false } });
  try { assert.equal((await u.call('POST', `/passes/${p.id}/duplicate`)).status, 422); } finally { await data.pass_reasons.updateOne({ _id: original.reasonId }, { $set: { isActive: true } }); }
});

test('notifications can be filtered by category, unread and words', async () => {
  await submitted('employee', { purpose: 'Category check' });
  while (await jobs.processEvents());
  const exec = await as('executive');
  const all = await exec.ok('GET', '/notifications?pageSize=100'), approvals = await exec.ok('GET', '/notifications?category=approvals&pageSize=100');
  assert.ok(approvals.length > 0);
  assert.ok(approvals.every((n: any) => ['APPROVAL_REQUIRED', 'PASS_SUBMITTED', 'PASS_STEP_APPROVED', 'PASS_REJECTED', 'PASS_ISSUED', 'PASS_REVOKED', 'PASS_EXPIRED'].includes(n.type)));
  assert.equal((await exec.ok('GET', '/notifications?category=gate&pageSize=100')).filter((n: any) => n.type === 'APPROVAL_REQUIRED').length, 0);
  const word = all[0].title.split(' ')[0], found = await exec.ok('GET', `/notifications?q=${encodeURIComponent(word)}&pageSize=100`);
  assert.ok(found.length > 0 && found.length <= all.length);
  await exec.ok('POST', '/notifications/read', {});
  assert.equal((await exec.ok('GET', '/notifications?unread=1')).length, 0);
  assert.equal((await exec.call('GET', '/notifications?category=nothing')).status, 422);
});

test('settings export without secrets, import with checks, and a change history', async () => {
  const admin = await as('admin');
  const file = await admin.ok('GET', '/settings/export');
  assert.equal(file.format, 'gpms-settings-1');
  assert.equal('branding.logo' in file.values, false);
  assert.doesNotMatch(JSON.stringify(file), /APP_KEY|MONGODB|SMTP|password/i);
  const { version } = await admin.ok('GET', '/settings');
  const changed = { ...file, values: { ...file.values, 'auth.session_idle_minutes': 45 } };
  const r = await admin.ok('POST', '/settings/import', { version, reason: 'Copy from the test server', file: changed });
  assert.deepEqual(r.changed, ['auth.session_idle_minutes']);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await admin.ok('GET', '/settings')).values['auth.session_idle_minutes'], 45);
  const bad = await admin.call('POST', '/settings/import', { version: version + 1, reason: 'Unknown key', file: { ...file, values: { 'no.such.setting': 1 } } });
  assert.equal(bad.status, 422);
  const stale = await admin.call('POST', '/settings/import', { version, reason: 'Old version', file });
  assert.equal(stale.status, 409, 'a file never overwrites a change made meanwhile');
  const history = await admin.ok('GET', '/settings/history');
  assert.equal(history[0].action, 'settings.import');
  assert.equal(history[0].after.reason, 'Copy from the test server');
  assert.equal((await (await as('employee')).call('GET', '/settings/export')).status, 403);
  await admin.ok('POST', '/settings/import', { version: version + 1, reason: 'Put it back', file });
});

test('system health shows the last checked backup and the audit chain check', async () => {
  const admin = await as('admin');
  await data.system_status.deleteMany({});
  let h = await admin.ok('GET', '/health');
  assert.equal(h.lastBackupAt, null);
  assert.equal(h.backupLate, true);
  assert.equal(h.auditCheck, null);
  const check = await admin.ok('POST', '/audit/verify');
  await data.system_status.updateOne({ _id: 'backup' }, { $set: { at: new Date(), records: 10 } }, { upsert: true });
  h = await admin.ok('GET', '/health');
  assert.equal(h.auditCheck.ok, check.ok);
  assert.equal(h.backupLate, false);
  assert.ok(h.lastBackupAt);
});
