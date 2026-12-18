// Quarantine of stored files, and moving everything to a new APP_KEY.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { ownerUri } from './database.ts';
import { as, c, close, draft, employeeId, issued, jobs, owner, pass, reason, resetLimits } from './helpers.ts';
const { config } = await import('../src/config/config.ts');
const { keysFrom } = await import('../src/utils/crypto.ts');
const { sealAudit, verifyAudit } = await import('../src/services/audit.ts');

after(close);
beforeEach(resetLimits);

test('files stored before a scanner was set up are checked later; an infected one is closed and reported', async () => {
  let answer = 'stream: OK', asked = 0;
  const scanner = createServer((s) => { s.on('data', (d: Buffer) => { if (d.subarray(-4).equals(Buffer.alloc(4))) { asked++; s.end(answer + '\0'); } }); s.on('error', () => {}); });
  await new Promise<void>((r) => scanner.listen(0, '127.0.0.1', r));
  const u = await as('employee'), admin = await as('admin'), id = await draft('employee'), up = (name: string) => u.ok('POST', `/passes/${id}/attachments?filename=${name}.pdf`, Buffer.from('%PDF-1.4 ' + name));
  const a = await up('letter');
  assert.equal((await admin.ok('GET', '/health')).notScanned, 1);
  await jobs.scanStored();
  assert.equal((await u.raw('GET', `/attachments/${a.id}`)).status, 200, 'nothing changes without a scanner');

  (config as any).CLAMAV_URL = `tcp://127.0.0.1:${(scanner.address() as AddressInfo).port}`;
  try {
    answer = 'INSTREAM size limit exceeded. ERROR';
    await jobs.scanStored();
    assert.equal((await admin.ok('GET', '/health')).notScanned, 1, 'no clear answer is not a clean file');
    answer = 'stream: Eicar-Test-Signature FOUND';
    await jobs.scanStored();
    await jobs.scanStored();
    assert.equal(asked, 2, 'a file is checked once');
    const refused = await u.call('GET', `/attachments/${a.id}`);
    assert.equal(refused.status, 409);
    assert.equal(refused.error.code, 'QUARANTINED');
    assert.equal(await c.security_incidents.countDocuments({ title: 'Virus found in a stored file', severity: 'HIGH', status: 'OPEN' }), 1);
    const [q] = await admin.ok('GET', '/quarantine');
    assert.deepEqual([q.id, q.filename, q.virus], [a.id, 'letter.pdf', 'Eicar-Test-Signature']);

    answer = 'stream: OK';
    const clean = await up('clean');
    assert.equal((await admin.ok('GET', '/health')).notScanned, 0);
    assert.equal((await admin.call('DELETE', `/quarantine/${clean.id}`)).status, 404, 'only quarantined files');
    assert.equal((await u.call('GET', '/quarantine')).status, 403);
    assert.equal((await u.call('DELETE', `/quarantine/${a.id}`)).status, 403);
    await admin.ok('DELETE', `/quarantine/${a.id}`);
    assert.equal((await admin.ok('GET', '/health')).quarantined, 0);
    assert.equal(await c.attachments.countDocuments({ _id: a.id }), 0);
  } finally { (config as any).CLAMAV_URL = ''; scanner.close(); }
});

test('a new APP_KEY opens everything the old one closed, and the audit chain stays proven', async () => {
  const oldKey = config.APP_KEY, newKey = randomBytes(32).toString('base64'), next = keysFrom(newKey);
  const run = (key: string, old: string, ...args: string[]) => spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/database/rotate-key.ts'), ...args], { encoding: 'utf8', env: { ...process.env, MONGODB_URI: ownerUri, APP_KEY: key, APP_KEY_OLD: old } });
  const { id, code } = await issued();
  const visit = await draft('employee', { type: 'VISITOR', reasonId: await reason('VISITOR', 'Meeting'), visitorName: 'Guest', contact: '0770000009', hostEmployeeId: await employeeId('E1003') });
  await (await as('employee')).ok('PUT', '/saved/unfinished', { type: 'VISITOR', version: 0, data: { purpose: 'Later' } });
  const secret = (await (await as('employee')).ok('POST', '/auth/mfa/setup')).secret;
  await sealAudit();
  assert.deepEqual((await verifyAudit()).ok, true);
  const before = await pass(visit), seals = await c.audit_seals.countDocuments(), enc = async () => (await pass(visit)).visitor.contactEnc;

  const dry = run(newKey, oldKey);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /would change/);
  assert.equal(await enc(), before.visitor.contactEnc, 'a check changes nothing');
  assert.equal(run(newKey, randomBytes(32).toString('base64'), '--apply').status, 1, 'a wrong old key is refused');
  assert.equal(await enc(), before.visitor.contactEnc);

  // One audit record was changed outside the system: a new seal would hide that, so nothing may be changed.
  const log = (await c.audit_logs.findOne({}, { sort: { _id: 1 } }))!;
  await owner.collection('audit_logs').updateOne({ _id: log._id }, { $set: { action: 'forged' } });
  const forged = run(newKey, oldKey, '--apply');
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /does not match its seal/);
  assert.equal(await enc(), before.visitor.contactEnc, 'refused before any change');
  await owner.collection('audit_logs').updateOne({ _id: log._id }, { $set: { action: log.action } });

  // An earlier run stopped in the middle: one value already uses the new key.
  await owner.collection<any>('gate_passes').updateOne({ _id: visit }, { $set: { 'visitor.contactEnc': next.encrypt('0770000009') } });
  const done = run(newKey, oldKey, '--apply');
  assert.equal(done.status, 0, done.stderr);
  assert.equal(next.decrypt(await enc()), '0770000009');
  assert.equal('GPMS1:' + next.decrypt((await pass(id)).qr.at(-1).enc), code, 'printed QR codes keep working');
  assert.equal(next.decrypt((await c.users.findOne({ username: 'employee' }))!.mfaSecretEnc), secret);
  assert.equal(JSON.parse(next.decrypt((await c.saved_items.findOne({ kind: 'DRAFT' }))!.dataEnc)).purpose, 'Later');
  assert.equal(await c.audit_seals.countDocuments(), seals, 'no seal is added or lost');
  assert.equal((await verifyAudit()).ok, false, 'the old key proves nothing any more');

  const again = run(newKey, oldKey, '--apply');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /changed 0 encrypted values, 0 audit seals/, 'safe to run again');
  // A server with the new key accepts the whole chain.
  const check = spawnSync(process.execPath, ['--input-type=module', '-e', `const a = await import(${JSON.stringify(new URL('../src/services/audit.ts', import.meta.url).href)}); console.log(JSON.stringify(await a.verifyAudit())); (await import(${JSON.stringify(new URL('../src/database/db.ts', import.meta.url).href)})).client.close();`], { encoding: 'utf8', env: { ...process.env, APP_KEY: newKey } });
  assert.equal(JSON.parse(check.stdout).ok, true, check.stderr);
  assert.ok(JSON.parse(check.stdout).checked >= seals);
});
