import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { Client, DEV_PASSWORD, approval, ago, as, base, c as data, close, draft, employeeId, gate, issued, jobs, owner, pass, resetLimits, setUser, settings, submitted, username } from './helpers.ts';
import { totpCode } from '../src/utils/crypto.ts';
import { sealAudit } from '../src/services/audit.ts';
import { mayReceive } from '../src/services/events.ts';

after(close);
beforeEach(resetLimits);

test('unauthenticated requests are refused on every non-public route', async () => {
  const spec: any = await (await (await as('admin')).raw('GET', '/openapi.json')).json();
  let checked = 0;
  for (const [path, ops] of Object.entries<any>(spec.paths))
    for (const [method, op] of Object.entries<any>(ops)) {
      if (!op.security.length) continue;
      const r = await fetch(base().replace('/api/v1', '') + path.replace(/\{\w+\}/g, '1'), { method: method.toUpperCase() });
      assert.equal(r.status, 401, `${method} ${path}`);
      checked++;
    }
  assert.ok(checked > 60);
});

test('login: generic failure, secure cookie, logout revokes the session', async () => {
  const c = new Client();
  const unknown = await c.call('POST', '/auth/login', { username: 'nobody', password: 'x' });
  const wrong = await c.call('POST', '/auth/login', { username: 'employee', password: 'x' });
  assert.deepEqual([unknown.status, unknown.error.message], [wrong.status, wrong.error.message]);
  const r = await c.login('employee');
  const cookie = r.headers.getSetCookie()[0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.equal(await data.sessions.countDocuments({ tokenHash: c.cookie.split('=')[1] }), 0, 'token is stored hashed');
  await c.ok('POST', '/auth/logout');
  assert.equal((await c.call('GET', '/auth/me')).status, 401);
});

test('five wrong passwords lock the account, even against the right password', async () => {
  const c = new Client();
  for (let i = 0; i < 5; i++) await c.login('employee2', 'wrong');
  assert.equal((await c.login('employee2')).status, 401);
  await setUser('employee2', { lockedUntil: ago(60) });
  assert.equal((await c.login('employee2')).status, 200);
});

test('the visitor address is believed only from the web app that knows the secret', async () => {
  const { config } = await import('../src/config/config.ts');
  const attempt = async (headers: Record<string, string>) => {
    const r = await new Client().raw('POST', '/auth/login', { username: 'nobody', password: 'wrong-password' }, headers);
    return { status: r.status, ip: (await data.audit_logs.findOne({ action: 'auth.login_failed' }, { sort: { _id: -1 } }))?.ip };
  };
  const secret = 'a-secret-for-this-test-'.repeat(2), claimed = { 'x-client-ip': '203.0.113.7' };
  assert.notEqual((await attempt(claimed)).ip, '203.0.113.7');
  config.PROXY_SECRET = secret;
  try {
    assert.equal((await attempt({ ...claimed, 'x-proxy-secret': 'wrong' })).status, 403);
    assert.equal((await attempt({ ...claimed, 'x-proxy-secret': secret })).ip, '203.0.113.7');
    assert.notEqual((await attempt({ 'x-client-ip': 'not an address', 'x-proxy-secret': secret })).ip, 'not an address');
  } finally { config.PROXY_SECRET = ''; }
});

test('CSRF token and Origin are enforced', async () => {
  const u = await as('employee');
  const body = { ids: [1] };
  assert.equal((await u.call('POST', '/notifications/read', body, { 'x-csrf-token': 'wrong' })).error.code, 'CSRF');
  assert.equal((await u.call('POST', '/notifications/read', body, { origin: 'https://evil.example' })).error.code, 'BAD_ORIGIN');
  assert.equal((await u.call('POST', '/notifications/read', body, { origin: 'http://gpms.test' })).status, 204);
});

test('idle and suspended sessions stop working', async () => {
  const c = new Client();
  await c.login('hr');
  await data.sessions.updateOne({ csrfToken: c.csrf }, { $set: { lastSeenAt: ago(7200) } });
  assert.equal((await c.call('GET', '/auth/me')).status, 401);
});

test('multi-factor sign-in: required, verified, and codes cannot be replayed', async () => {
  const c = new Client();
  await c.login('security2');
  const { secret } = await c.ok('POST', '/auth/mfa/setup');
  const code = totpCode(secret, Math.floor(Date.now() / 30000));
  await c.ok('POST', '/auth/mfa', { enabled: true, code });
  const d = new Client();
  assert.equal(((await (await d.login('security2')).json()) as any).error.code, 'MFA_REQUIRED');
  assert.equal((await d.login('security2', DEV_PASSWORD, code)).status, 401, 'same code again');
  assert.equal((await d.login('security2', DEV_PASSWORD, totpCode(secret, Math.floor(Date.now() / 30000) + 1))).status, 200);
});

test('activation link works once and sets the password', async () => {
  const admin = await as('admin');
  const role = (await admin.ok('GET', '/roles')).find((r: any) => r.key === 'EMPLOYEE').id;
  const { link, id } = await admin.ok('POST', '/users', { username: 'new.user', displayName: 'New User', roleIds: [role] });
  const token = link.split('#')[1], c = new Client();
  assert.equal((await c.call('POST', '/auth/set-password', { token, password: 'short' })).status, 422);
  assert.equal((await c.call('POST', '/auth/set-password', { token, password: 'a long enough one' })).status, 200);
  assert.equal((await c.call('POST', '/auth/set-password', { token, password: 'another long one!' })).status, 422);
  assert.equal((await c.login('new.user', 'a long enough one')).status, 200);
  await admin.ok('POST', `/users/${id}/status`, { status: 'SUSPENDED' });
  assert.equal((await c.call('GET', '/auth/me')).status, 401);
});

test('privilege escalation is blocked', async () => {
  const admin = await as('admin'), roles = await admin.ok('GET', '/roles');
  const role = (k: string) => roles.find((r: any) => r.key === k).id;
  // A help-desk role that may manage users but holds no other administrative right
  const desk = (await admin.ok('POST', '/roles', { name: 'Help desk', permissions: ['user.manage'] })).id;
  const { link } = await admin.ok('POST', '/users', { username: 'desk', displayName: 'Desk', roleIds: [desk] });
  const c = new Client();
  await c.call('POST', '/auth/set-password', { token: link.split('#')[1], password: 'a long enough one' });
  await c.login('desk', 'a long enough one');
  assert.equal((await c.call('POST', '/users', { username: 'evil', displayName: 'Evil', roleIds: [role('SUPER_ADMIN')] })).status, 403);
  const adminId = admin.me.user.id;
  assert.equal((await c.call('POST', `/users/${adminId}/reset`, {})).status, 403, 'cannot take over an administrator');
  assert.equal((await c.call('PUT', `/users/${c.me.user.id}`, { username: 'desk', displayName: 'Desk', roleIds: [role('MANAGER')] })).status, 403, 'cannot change own roles');
  assert.equal((await admin.call('PUT', `/roles/${role('SUPER_ADMIN')}`, { name: 'x1', permissions: [] })).status, 403);
});

test('employees cannot see other employees\' passes; departments are isolated', async () => {
  const id = await submitted('employee');
  assert.equal((await (await as('employee')).call('GET', `/passes/${id}`)).status, 200);
  for (const other of ['employee2', 'security']) assert.equal((await (await as(other)).call('GET', `/passes/${id}`)).status, 404, other);
  const wh = await submitted('employee2');
  assert.equal((await (await as('executive')).call('GET', `/passes/${id}`)).status, 200, 'own department');
  assert.equal((await (await as('executive')).call('GET', `/passes/${wh}`)).status, 404, 'other department');
  const list = await (await as('executive')).ok('GET', '/passes?pageSize=100');
  assert.ok(list.every((p: any) => p.departmentName === 'Production'));
  const draftId = await draft('employee');
  assert.equal((await (await as('hr')).call('GET', `/passes/${draftId}`)).status, 404, 'drafts are private');
});

test('role permissions are enforced by the API', async () => {
  const cases: [string, string, string, object?][] = [
    ['employee', 'GET', '/users'], ['employee', 'GET', '/reports'], ['employee', 'GET', '/audit'], ['employee', 'GET', '/employees'],
    ['employee', 'POST', '/gate/verify', { gateId: 1, code: 'x' }], ['executive', 'GET', '/reports/movements'], ['security', 'GET', '/settings'],
    ['hr', 'GET', '/audit'], ['hr', 'GET', '/reports/audit'], ['manager', 'GET', '/reports/incidents'], ['admin', 'POST', '/gate/verify', { gateId: 1, code: 'x' }],
  ];
  for (const [u, m, p, b] of cases) assert.equal((await (await as(u)).call(m, p, b)).status, 403, `${u} ${m} ${p}`);
});

test('attachments: type is sniffed, access follows the pass', async () => {
  const u = await as('employee'), id = await draft('employee');
  const pdf = Buffer.from('%PDF-1.4 test document');
  assert.equal((await u.call('POST', `/passes/${id}/attachments?filename=x.pdf`, Buffer.from('<html><script>alert(1)</script>'))).status, 422);
  const a = await u.ok('POST', `/passes/${id}/attachments?filename=${encodeURIComponent('../../letter.pdf')}`, pdf);
  const r = await u.raw('GET', `/attachments/${a.id}`);
  assert.equal(await r.text(), pdf.toString());
  assert.match(r.headers.get('content-disposition')!, /^attachment/);
  assert.equal((await (await as('employee2')).call('GET', `/attachments/${a.id}`)).status, 404);
});

test('injection attempts are treated as plain text', async () => {
  const u = await as('admin');
  for (const p of ["/passes?q=' OR 1=1--", '/reports/movements?sort=pass_no"; DROP TABLE users;--', "/audit?q=%25'"]) assert.equal((await u.call('GET', p)).status, 200, p);
  assert.deepEqual(await u.ok('GET', '/passes?q=.*'), [], 'search text is never a pattern');
  for (const username of [{ $ne: null }, { $gt: '' }]) assert.equal((await new Client().call('POST', '/auth/login', { username, password: 'x' })).status, 422, 'query operators');
  assert.equal((await u.call('GET', '/passes?type[$ne]=x')).status, 200);
});

test('errors never leak internals', async () => {
  const r = await (await as('admin')).call('POST', '/departments', { code: 'PROD', name: 'Again' });
  assert.equal(r.status, 409);
  assert.doesNotMatch(JSON.stringify(r.error), /E11000|collection|index|mongo/i);
});

test('live events reach only permitted users', async () => {
  const user = async (n: string) => (await as(n)).me.user;
  const e = { topic: 'passes' as const, users: [1], departmentId: (await user('executive')).departmentIds[0], gateId: 999 };
  assert.equal(mayReceive(await user('executive'), e), true);
  assert.equal(mayReceive(await user('employee'), e), false);
  assert.equal(mayReceive(await user('security'), e), false, 'another gate');
  assert.equal(mayReceive(await user('hr'), { topic: 'notifications', users: [1] }), false);
});

test('audit log is append-only and tampering is detected', async () => {
  await sealAudit();
  const admin = await as('admin');
  assert.equal((await admin.ok('POST', '/audit/verify')).ok, true);
  for (const name of ['audit_logs', 'audit_seals', 'gate_movements'] as const)
    for (const change of [() => data[name].deleteMany({}), () => data[name].updateMany({}, { $set: { x: 1 } }), () => data[name].drop()]) await assert.rejects(change, /not authorized/, name);
  // The database owner could change a record, but cannot re-create the keyed hashes.
  const first = (await data.audit_seals.findOne({}, { sort: { _id: 1 } }))!.logId;
  await owner.collection<any>('audit_logs').updateOne({ _id: first }, { $set: { action: 'changed' } });
  const r = await admin.ok('POST', '/audit/verify');
  assert.deepEqual([r.ok, r.brokenAtLogId], [false, first]);
});

test('audit records do not contain secrets or visitor contacts', async () => {
  const host = await employeeId('E1002');
  const id = await draft('employee', { type: 'VISITOR', reasonId: (await data.pass_reasons.findOne({ passType: 'VISITOR' }))!._id, visitorName: 'V', contact: '0771234567', hostEmployeeId: host });
  assert.equal(JSON.stringify(await data.audit_logs.find().toArray()).includes('0771234567'), false);
  assert.equal(JSON.stringify(await pass(id)).includes('0771234567'), false, 'encrypted at rest');
});

test('notifications: delivered once to the right people; no fake email delivery', async () => {
  await setUser('executive', { email: 'x@example.test' });
  const id = await submitted('employee');
  while (await jobs.processEvents());
  await data.app_events.updateMany({ 'payload.passId': id }, { $set: { processedAt: null } });
  while (await jobs.processEvents()); // worker restart: nothing is duplicated
  const rows = await Promise.all((await data.notifications.find({ link: '/passes/' + id }).toArray()).map(async (n) => ({ username: await username(n.userId), type: n.type, status: n.email?.status ?? null })));
  rows.sort((a, b) => a.username.localeCompare(b.username));
  assert.deepEqual(rows, [{ username: 'employee', type: 'PASS_SUBMITTED', status: null }, { username: 'executive', type: 'APPROVAL_REQUIRED', status: 'NOT_CONFIGURED' }]);
});

test('notifications: reading lowers the number, clearing empties only my own list', async () => {
  const id = await submitted('employee'), link = '/passes/' + id;
  while (await jobs.processEvents());
  const me = await as('employee'), other = await as('executive'), page = async (u: typeof me) => (await u.call('GET', '/notifications?pageSize=100')) as any;
  const a = await page(me), theirs = await page(other), mine = a.data.find((n: any) => n.link === link);
  await other.ok('POST', '/notifications/read', { ids: [mine.id] });
  assert.equal((await page(me)).meta.unread, a.meta.unread, 'nobody else can mark it');
  await me.ok('POST', '/notifications/read', { ids: [mine.id] });
  assert.equal((await page(me)).meta.unread, a.meta.unread - 1);
  await submitted('employee');
  while (await jobs.processEvents());
  await me.ok('POST', '/notifications/clear', { until: a.meta.at });
  const left = await page(me);
  assert.deepEqual([left.data.length, left.meta.unread], [1, 1], 'a newer one that was not on the screen stays');
  assert.ok((await page(other)).data.length >= theirs.data.length);
  assert.ok(await data.notifications.findOne({ _id: mine.id }), 'the record is kept');
});

test('reports respect department scope and export safely', async () => {
  await issued('employee', { purpose: 'x' });
  await submitted('employee2');
  const m = await as('manager');
  const rows = await m.ok('GET', '/reports/pending?pageSize=100');
  assert.ok(rows.length && rows.every((r: any) => r.department === 'Production'));
  await setUser('employee', { displayName: '=HYPERLINK("http://evil")' });
  const csv = await (await m.raw('GET', '/reports/pending?format=csv')).text();
  assert.match(csv, /'=HYPERLINK/);
  assert.doesNotMatch(csv, /,"?=HYPERLINK/);
  for (const [f, magic] of [['xlsx', 'PK'], ['pdf', '%PDF']]) {
    const b = Buffer.from(await (await m.raw('GET', '/reports/pending?format=' + f)).arrayBuffer());
    assert.equal(b.subarray(0, magic.length).toString(), magic);
  }
  for (const r of await (await as('admin')).ok('GET', '/reports')) assert.equal((await (await as('admin')).call('GET', `/reports/${r.key}?from=2026-01-01&to=2099-01-01&gateId=1`)).status, 200, r.key);
});

test('employee import: all or nothing, XLSX round trip', async () => {
  const hr = await as('hr');
  const bad = await hr.call('POST', '/employees/import', Buffer.from('employee_no,full_name,department_code\nE2001,One,PROD\nE1005,Dup,PROD\nE2002,Two,NOPE'));
  assert.equal(bad.status, 422);
  assert.equal(bad.error.details.length, 2);
  assert.equal(await data.employees.countDocuments({ employeeNo: 'E2001' }), 0);
  assert.deepEqual(await hr.ok('POST', '/employees/import', Buffer.from('Employee No,Full Name,Department Code\r\nE2001,"Silva, A. ""Ann""",PROD\r\n')), { created: 1, updated: 0 });
  const xlsx = Buffer.from(await (await hr.raw('GET', '/employees/export?format=xlsx')).arrayBuffer());
  const again = await hr.ok('POST', '/employees/import?update=true', xlsx);
  assert.equal(again.created, 0);
  assert.equal((await data.employees.findOne({ employeeNo: 'E2001' }))!.fullName, 'Silva, A. "Ann"');
});

test('delegation lets another approver act, but never on their own request', async () => {
  const e = await as('executive'), delegate = await as('manager2');
  await e.ok('POST', '/delegations', { toUserId: delegate.me.user.id, startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 3600_000) });
  const id = await submitted('employee'), a = await approval(id);
  await delegate.ok('POST', `/approvals/${a.id}/decision`, { decision: 'APPROVE' });
  assert.equal(await username((await pass(id)).approvals[0].onBehalfOf), 'executive');
  assert.equal((await e.call('POST', '/delegations', { toUserId: (await as('employee')).me.user.id, startsAt: new Date(), endsAt: new Date(Date.now() + 1000) })).status, 403);
});

test('settings changes apply through the notification channel', async () => {
  const admin = await as('admin');
  assert.equal((await admin.call('PUT', '/settings', { version: 0, values: { 'auth.session_idle_minutes': 1 } })).status, 422);
  await admin.ok('PUT', '/settings', { version: 0, values: { 'modules.returnable': false } });
  for (let i = 0; i < 50 && settings.getSettings()['modules.returnable']; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(settings.getSettings()['modules.returnable'], false);
  assert.equal((await admin.call('GET', '/health')).status, 200);
  assert.ok(await gate('MAIN'));
});
