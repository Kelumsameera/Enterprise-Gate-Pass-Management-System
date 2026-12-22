// Regression tests for defects found in the release-candidate review.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { tmpdir } from 'node:os';
import { ownerUri } from './database.ts';
import { Client, ago, as, c as data, close, db, draft, employeeId, issued, owner, pass, qr, resetLimits, setPass, verify } from './helpers.ts';

after(close);
beforeEach(resetLimits);
const account = async (username: string, permissions: string[], extra: object = {}) => {
  const admin = await as('admin');
  const role = (await admin.ok('POST', '/roles', { name: 'Role ' + username, permissions })).id;
  const { link, id } = await admin.ok('POST', '/users', { username, displayName: username, roleIds: [role], ...extra });
  const c = new Client();
  await c.call('POST', '/auth/set-password', { token: link.split('#')[1], password: 'a long enough one' });
  await c.login(username, 'a long enough one');
  return Object.assign(c, { role, id });
};

test('background refreshes and live streams do not keep an idle session alive', async () => {
  const c = new Client();
  await c.login('hr');
  const age = async () => (Date.now() - (await data.sessions.findOne({ csrfToken: c.csrf }))!.lastSeenAt) / 1000;
  await data.sessions.updateOne({ csrfToken: c.csrf }, { $set: { lastSeenAt: ago(3000) } });
  await c.call('GET', '/passes', undefined, { 'x-background': '1' });
  assert.ok((await age()) >= 3000);
  await c.ok('GET', '/passes');
  assert.ok((await age()) < 60, 'real use does');
});

test('a role manager cannot hand out, or edit away, rights they do not hold', async () => {
  const c = await account('rolemgr', ['role.manage']);
  assert.equal((await c.call('POST', '/roles', { name: 'Backdoor', permissions: ['user.manage'] })).status, 403);
  const victim = (await (await as('admin')).ok('POST', '/roles', { name: 'Auditors', permissions: ['audit.view'] })).id;
  assert.equal((await c.call('PUT', `/roles/${victim}`, { name: 'Auditors', permissions: [] })).status, 403);
  const plain = (await c.ok('POST', '/roles', { name: 'Plain', permissions: ['report.view'] })).id;
  assert.equal((await c.call('PUT', `/roles/${plain}`, { name: 'Plain', permissions: ['settings.manage'] })).status, 403);
});

test('one person can get roles and extra permissions, within the rights of the giver', async () => {
  const admin = await as('admin'), p = await account('person', ['report.view']), desk = await account('deskonly', ['user.manage']), both = await account('accessmgr', ['user.manage', 'role.manage']);
  const set = (who: typeof admin, extraPermissions: string[], id = p.id) => who.call('PUT', `/users/${id}/access`, { roleIds: [p.role], extraPermissions });
  assert.equal((await p.call('GET', '/audit')).status, 403);
  assert.equal((await set(admin, ['audit.view', 'report.view'])).status, 204);
  assert.equal((await p.call('GET', '/audit')).status, 200, 'works at once');
  assert.deepEqual((await data.users.findOne({ username: 'person' }))!.extraPermissions, ['audit.view'], 'what the role gives is not stored twice');
  assert.equal((await set(desk, [])).status, 403, 'needs the right to manage roles too');
  assert.equal((await set(both, [])).status, 403, 'cannot change someone with administrative rights they lack');
  assert.equal((await set(admin, ['nonsense'])).status, 422);
  assert.equal((await set(admin, [])).status, 204);
  assert.equal((await p.call('GET', '/audit')).status, 403, 'removed at once');
  assert.equal((await set(both, ['settings.manage'])).status, 403, 'cannot hand out what they do not hold');
  assert.equal((await set(both, ['report.export'], both.id)).status, 403, 'nobody changes their own');
  assert.equal((await set(admin, ['approval.decide'])).status, 204);
  assert.ok((await admin.ok('GET', '/workflows/approvers')).some((x: any) => x.id === p.id));
  assert.equal((await data.audit_logs.countDocuments({ action: 'user.access' })), 3);
});

test('HR cannot suspend an administrator through the employee record', async () => {
  const hr = await as('hr');
  const e = (await hr.ok('POST', '/employees', { employeeNo: 'A900', fullName: 'Admin Person', departmentId: (await data.departments.findOne())!._id })).id;
  await account('linkedadmin', ['settings.manage'], { employeeId: e });
  assert.equal((await hr.call('POST', `/employees/${e}/status`, { status: 'INACTIVE' })).status, 403);
  assert.equal((await data.users.findOne({ username: 'linkedadmin' }))!.status, 'ACTIVE');
  const u = await account('selflink', ['user.manage']);
  assert.equal((await u.call('PUT', `/users/${u.id}`, { username: 'selflink', displayName: 'x', roleIds: [u.role], employeeId: await employeeId('E1002') })).status, 403, 'cannot become another employee');
});

test('gate officers see a pass but not an employee\'s private documents', async () => {
  const id = await draft('employee');
  const file = (await (await as('employee')).ok('POST', `/passes/${id}/attachments?filename=medical.pdf`, Buffer.from('%PDF-1.4 private'))).id;
  await (await as('employee')).ok('POST', `/passes/${id}/submit`);
  await setPass(id, { status: 'ISSUED' });
  const officer = await as('security');
  assert.deepEqual((await officer.ok('GET', `/passes/${id}`)).attachments, []);
  assert.equal((await officer.raw('GET', `/attachments/${file}`)).status, 404);
  assert.equal((await (await as('executive')).raw('GET', `/attachments/${file}`)).status, 200, 'the approver can');
});

test('replacing a QR code cancels a scan that is waiting for confirmation', async () => {
  const p = await issued();
  const v = await verify(p.code);
  await (await as('employee')).ok('POST', `/passes/${p.id}/qr/rotate`);
  assert.equal((await (await as('security')).call('POST', '/gate/movements', { verificationId: v.verificationId })).status, 410);
  assert.equal((await verify(await qr(p.id))).ok, true, 'the new code works');
});

test('twenty officers scanning one pass at once record one movement', async () => {
  const p = await issued(), officer = await as('security');
  const ids = await Promise.all(Array.from({ length: 20 }, async () => (await verify(p.code)).verificationId));
  const r = await Promise.all(ids.map((verificationId) => officer.call('POST', '/gate/movements', { verificationId })));
  assert.equal(r.filter((x) => x.status === 200).length, 1);
  assert.equal(await data.gate_movements.countDocuments({ passId: p.id }), 1);
});

test('administrators can be required to use multi-factor sign-in', async () => {
  const admin = await as('admin');
  await admin.ok('PUT', '/settings', { version: 0, values: { 'auth.require_admin_mfa': true } });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await admin.call('GET', '/users')).error.code, 'MFA_SETUP_REQUIRED');
  assert.equal((await admin.ok('GET', '/auth/me')).mfaSetupRequired, true);
  assert.equal((await (await as('employee')).call('GET', '/passes')).status, 200, 'others are not affected');
  await data.system_settings.updateOne({ _id: 'auth.require_admin_mfa' as any }, { $set: { value: false } });
  await db.add('live_events', { topic: 'settings', at: new Date() });
  await new Promise((r) => setTimeout(r, 300));
});

test('a new sign-in never reuses the session the browser already had', async () => {
  const c = new Client();
  c.cookie = 'gpms_session=chosen-by-attacker';
  await c.login('hr');
  assert.doesNotMatch(c.cookie, /chosen-by-attacker/);
});

test('reset requests are limited per account, whoever sends them', async () => {
  const c = new Client(), codes = [];
  for (let i = 0; i < 4; i++) codes.push((await c.call('POST', '/auth/forgot-password', { username: 'no.such.person' })).status);
  assert.deepEqual(codes, [200, 200, 200, 429], 'same for unknown accounts');
});

test('production refuses to start without HTTPS or with half an email setup', () => {
  const start = (env: object) => spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/config/config.ts')], { env: { ...process.env, NODE_ENV: 'production', MONGODB_DB_NAME: '', MONGODB_URI: 'mongodb+srv://u:p@db.example', ...env }, encoding: 'utf8' });
  assert.match(start({ APP_URL: 'http://gpms.test' }).stderr, /https/);
  assert.match(start({ APP_URL: 'https://gpms.test', SMTP_URL: 'smtp://mail', MAIL_FROM: '' }).stderr, /MAIL_FROM/);
  assert.match(start({ APP_URL: 'https://gpms.test', MICROSOFT_CLIENT_ID: 'app', MICROSOFT_TENANT_ID: 'tenant' }).stderr, /MICROSOFT_CLIENT_SECRET/);
  assert.match(start({ APP_URL: 'https://gpms.test', MONGODB_URI: 'mongodb://db.example' }).stderr, /TLS/);
  assert.match(start({ APP_URL: 'https://gpms.test', MONGODB_DB_NAME: 'GatePassesManagementSystem_test' }).stderr, /MONGODB_DB_NAME/);
  assert.equal(start({ APP_URL: 'https://gpms.test' }).status, 0);
});

test('retention: off by default, needs approval, respects holds, keeps the audit chain valid', async () => {
  const admin = await as('admin');
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/jobs/retention.ts'), ...args], {
      env: { ...process.env, MONGODB_URI: ownerUri, ARCHIVE_DIR: resolve(tmpdir(), 'gpms-archive-' + process.pid) }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const { sealAudit } = await import('../src/services/audit.ts');
  const gone = await issued(), held = await issued();
  for (const p of [gone, held]) {
    const v = await verify(p.code);
    await (await as('security')).ok('POST', '/gate/movements', { verificationId: v.verificationId });
    await setPass(p.id, { status: 'COMPLETED', updatedAt: ago(400 * 86_400) });
  }
  const heldNo = (await pass(held.id)).passNo;
  const hold = await admin.ok('POST', '/legal-holds', { passNo: heldNo, reason: 'Court case' });
  const exists = async (id: number) => !!(await pass(id));
  const policy = (category: string, body: object = {}) => admin.call('PUT', `/retention/${category}`, { keepDays: 365, archive: true, enabled: true, approvalRef: 'Board minute 12', ...body });

  run('--apply');
  assert.ok(await exists(gone.id), 'nothing is removed by default');
  assert.equal((await policy('passes', { approvalRef: '' })).status, 422, 'approval is required');
  assert.equal((await (await as('hr')).call('GET', '/retention')).status, 403);
  await policy('passes');
  await policy('movements_employee');
  assert.equal((await admin.ok('GET', '/retention')).find((r: any) => r.category === 'movements_employee').due, 1);
  run();
  assert.ok(await exists(gone.id), 'a report changes nothing');
  run('--apply');
  assert.equal(await exists(gone.id), false);
  assert.ok(await exists(held.id), 'legal hold');

  // The audit log: blocked by the hold, then shortened without breaking the chain.
  await sealAudit();
  const logs = owner.collection<any>('audit_logs'), oldest = await logs.find().sort({ createdAt: 1, _id: 1 }).limit(21).toArray();
  await owner.collection('audit_seals').deleteMany({});
  await logs.updateMany({ _id: { $in: oldest.map((l) => l._id) } }, { $set: { createdAt: ago(800 * 86_400) } });
  await sealAudit();
  await policy('audit_logs');
  const count = async () => data.audit_logs.countDocuments({ createdAt: { $lt: ago(700 * 86_400) } });
  run('--apply');
  assert.equal(await count(), 21);
  await admin.ok('POST', `/legal-holds/${hold.id}/release`);
  run('--apply');
  assert.equal(await count(), 0);
  await sealAudit();
  assert.equal((await admin.ok('POST', '/audit/verify')).ok, true);
  await owner.collection('audit_anchors').updateMany({}, { $set: { hash: 'forged' } });
  assert.equal((await admin.ok('POST', '/audit/verify')).ok, false, 'a forged starting point is detected');
});
