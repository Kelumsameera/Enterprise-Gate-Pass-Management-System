// Registration, its approval, and sign-in with Google. Google itself is replaced inside this test; nothing leaves the computer.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

Object.assign(process.env, { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret' });
const { Client, DEV_PASSWORD, as, base, c, close, jobs, resetLimits, setUser, settings } = await import('./helpers.ts');
const { encrypt, totpCode } = await import('../src/utils/crypto.ts');
after(close);
beforeEach(resetLimits);

const real = globalThis.fetch;
let answer: Record<string, unknown> = {}, exchanged: URLSearchParams | null = null;
globalThis.fetch = (async (url: any, init: any) => {
  if (String(url) !== 'https://oauth2.googleapis.com/token') return real(url, init);
  exchanged = init.body;
  return Response.json({ id_token: ['x', Buffer.from(JSON.stringify(answer)).toString('base64url'), 'x'].join('.') });
}) as typeof fetch;

/** A browser: keeps every cookie and never follows redirects by itself. */
class Browser {
  jar = new Map<string, string>();
  async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const r = await real(base() + path, { method, redirect: 'manual', headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const x of r.headers.getSetCookie()) { const [k, v] = x.split(';')[0].split('='); if (v) this.jar.set(k, v); else this.jar.delete(k); }
    const text = await r.text();
    return { status: r.status, to: r.headers.get('location'), ...(text.startsWith('{') ? JSON.parse(text) : {}) };
  }
  /** Goes to Google and comes back as this person. */
  async google(sub: string, change: object = {}, start?: string) {
    const url = new URL(start ?? (await this.send('POST', '/auth/google', { next: '/passes' })).data.url), q = url.searchParams;
    answer = { iss: 'https://accounts.google.com', aud: 'test-client', exp: Date.now() / 1000 + 600, nonce: q.get('nonce'), sub, email: `${sub}@example.test`, email_verified: true, name: 'Google Name', ...change };
    return this.send('GET', `/auth/google/callback?code=abc&state=${q.get('state')}`);
  }
}
const details = { fullName: 'Nimal Perera', phone: '077 123 4567', password: 'A-long-password-1' };
const addEmployee = async (employeeNo: string, fullName: string) => {
  const hr = await as('hr'), departmentId = (await c.departments.findOne({ code: 'PROD' }))!._id;
  return (await hr.ok('POST', '/employees', { employeeNo, fullName, departmentId })).id as number;
};

test('a person registers, waits, and can sign in only after HR approves', async () => {
  const id = await addEmployee('E2001', 'Nimal Perera'), visitor = new Browser();
  const { data } = await visitor.send('POST', '/auth/register', { ...details, employeeNo: 'e2001' });
  assert.match(data.reference, /^\d{6}$/);
  assert.equal((await new Client().login('E2001', details.password)).status, 401, 'not before approval');
  while (await jobs.processEvents());
  for (const u of ['hr', 'admin']) assert.ok((await (await as(u)).call('GET', '/notifications')).data.some((n: any) => n.type === 'ACCOUNT_REQUEST'), u);

  const hr = await as('hr'), [r] = (await hr.call('GET', '/registrations')).data;
  assert.deepEqual([r.reference, r.recordName, r.employeeId, r.hasAccount], [data.reference, 'Nimal Perera', id, false]);
  assert.ok(!/scrypt|passwordHash|googleSub/.test(JSON.stringify(r)));
  for (const u of ['employee', 'manager', 'gm', 'security']) assert.equal((await (await as(u)).call('POST', `/registrations/${r.id}/approve`, { employeeId: id, username: 'E2001' })).status, 403, u);
  const manager = (await c.roles.findOne({ key: 'MANAGER' }))!._id;
  assert.equal((await hr.call('POST', `/registrations/${r.id}/approve`, { employeeId: id, username: 'E2001', roleIds: [manager] })).status, 403, 'HR gives the Employee role only');
  const both = await Promise.all([hr, await as('admin')].map((x) => x.call('POST', `/registrations/${r.id}/approve`, { employeeId: id, username: 'E2001' })));
  assert.deepEqual(both.map((x) => x.status).sort(), [204, 409], 'decided once');
  const me = new Client();
  assert.equal((await me.login('e2001', details.password)).status, 200);
  assert.deepEqual([me.me.user.displayName, me.me.user.roles.map((x: any) => x.key)], ['Nimal Perera', ['EMPLOYEE']]);
  assert.equal((await c.account_requests.findOne({ _id: r.id }))!.passwordHash, null);
});

test('registration reveals nothing, cannot take over an account, and can be refused or closed', async () => {
  const b = new Browser(), ask = (employeeNo: string, over = {}) => b.send('POST', '/auth/register', { ...details, employeeNo, ...over });
  const known = await ask('E1005'), unknown = await ask('NOBODY-1');
  assert.deepEqual([known.status, Object.keys(known.data)], [unknown.status, Object.keys(unknown.data)]);
  assert.equal((await ask('E2002', { password: 'short' })).status, 422);
  assert.equal((await ask('E2002', { password: null })).error.details[0].field, 'password');
  const hr = await as('hr'), rows = (await hr.call('GET', '/registrations')).data, taken = rows.find((r: any) => r.employeeNo === 'E1005'), nobody = rows.find((r: any) => r.employeeNo === 'NOBODY-1');
  assert.deepEqual([taken.hasAccount, nobody.employeeId], [true, null]);
  assert.equal((await hr.call('POST', `/registrations/${taken.id}/approve`, { employeeId: taken.employeeId, username: 'other' })).status, 409);
  assert.equal((await new Client().login('employee')).status, 200, 'the real account is untouched');
  assert.equal((await hr.call('GET', '/registrations')).data.length, rows.length, 'a refused approval leaves the request waiting');
  assert.equal((await hr.call('POST', `/registrations/${taken.id}/reject`, { reason: 'Not this person' })).status, 204);
  assert.equal((await hr.call('GET', '/registrations?status=REJECTED')).data[0].reason, 'Not this person');
  for (let i = 0; i < 2; i++) await ask('E1005');
  assert.equal((await ask('E1005')).status, 429);
  await c.system_settings.updateOne({ _id: 'auth.registration' as any }, { $set: { value: false } });
  await settings.loadSettings();
  assert.equal((await ask('E2003')).status, 403);
  await c.system_settings.updateOne({ _id: 'auth.registration' as any }, { $set: { value: true } });
  await settings.loadSettings();
});

test('Google: a new person registers with it, and it works after approval', async () => {
  const id = await addEmployee('E2010', 'Kamala Silva'), b = new Browser();
  const back = await b.google('g-kamala');
  assert.match(back.to!, /\/register\?google=1$/);
  assert.ok(exchanged!.get('code_verifier') && exchanged!.get('redirect_uri') === 'http://gpms.test/api/v1/auth/google/callback');
  assert.ok(![...b.jar.keys()].includes('gpms_session'), 'Google alone gives no access');
  assert.deepEqual((await b.send('GET', '/auth/register')).data.google, { name: 'Google Name', email: 'g-kamala@example.test' });
  assert.equal((await b.send('POST', '/auth/register', { employeeNo: 'E2010', fullName: 'Kamala Silva', phone: details.phone, google: true })).status, 200);
  const hr = await as('hr'), r = (await hr.call('GET', '/registrations')).data.find((x: any) => x.employeeNo === 'E2010');
  assert.equal((await hr.call('POST', `/registrations/${r.id}/approve`, { employeeId: id, username: 'E2010' })).status, 204);
  assert.equal((await b.google('g-kamala')).to, 'http://gpms.test/passes');
  assert.equal((await b.send('GET', '/auth/me')).data.user.username, 'E2010');
  await setUser('E2010', { status: 'SUSPENDED' });
  assert.match((await new Browser().google('g-kamala')).to!, /google=closed/);
});

test('Google: forged, old and foreign answers are refused', async () => {
  for (const change of [{ aud: 'other-app' }, { nonce: 'old' }, { exp: 1 }, { iss: 'https://evil.test' }, { email_verified: false }]) assert.match((await new Browser().google('g-x', change)).to!, /google=failed/, JSON.stringify(change));
  const victim = new Browser();
  await victim.send('POST', '/auth/google', {});
  assert.match((await victim.send('GET', '/auth/google/callback?code=abc&state=attacker')).to!, /google=failed/);
  assert.match((await new Browser().send('GET', '/auth/google/callback?code=abc&state=x')).to!, /google=failed/, 'no sign-in was started here');
  for (const next of ['//evil.test', 'https://evil.test/', '/\\evil.test']) {
    const b = new Browser(), { data } = await b.send('POST', '/auth/google', { next });
    await c.users.updateOne({ username: 'employee2' }, { $set: { googleSub: 'g-next' } });
    assert.equal((await b.google('g-next', {}, data.url)).to, 'http://gpms.test/', next);
  }
  const forged = new Browser();
  forged.jar.set('gpms_google_register', encodeURIComponent(encrypt(JSON.stringify({ kind: 'code', until: Date.now() + 9e5, note: { sub: 'x' } }))));
  assert.equal((await forged.send('GET', '/auth/register')).data.google, null, 'a note made for another step');
});

test('Google: connecting needs the password, MFA still applies, recovery disconnects', async () => {
  const b = new Browser();
  await b.send('POST', '/auth/login', { username: 'executive', password: DEV_PASSWORD });
  const csrf = { 'x-csrf-token': (await b.send('GET', '/auth/me')).data.csrfToken };
  assert.equal((await b.send('POST', '/profile/google', { password: 'wrong' }, csrf)).status, 422);
  const { data } = await b.send('POST', '/profile/google', { password: DEV_PASSWORD }, csrf);
  assert.match((await b.google('g-exec', {}, data.url)).to!, /profile\?google=connected/);
  const second = new Browser();
  await second.send('POST', '/auth/login', { username: 'manager', password: DEV_PASSWORD });
  const other = { 'x-csrf-token': (await second.send('GET', '/auth/me')).data.csrfToken };
  assert.match((await second.google('g-exec', {}, (await second.send('POST', '/profile/google', { password: DEV_PASSWORD }, other)).data.url)).to!, /google=taken/);

  const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  await setUser('executive', { mfaEnabled: true, mfaSecretEnc: encrypt(secret), mfaLastStep: 0 });
  const phone = new Browser();
  assert.match((await phone.google('g-exec')).to!, /login\?google=code&next=%2Fpasses/);
  assert.equal((await phone.send('GET', '/auth/me')).status, 401);
  assert.equal((await phone.send('POST', '/auth/google/code', { code: '000000' })).status, 401);
  assert.equal((await phone.send('POST', '/auth/google/code', { code: totpCode(secret, Math.floor(Date.now() / 30_000)) })).status, 200);
  assert.equal((await phone.send('GET', '/auth/me')).data.user.username, 'executive');
  await setUser('executive', { mfaEnabled: false });

  const id = (await c.users.findOne({ username: 'executive' }))!._id, { link } = await (await as('admin')).ok('POST', `/users/${id}/reset`, {});
  assert.equal((await new Browser().send('POST', '/auth/set-password', { token: link.split('#')[1], password: 'New-Password-2026!' })).status, 200);
  assert.match((await new Browser().google('g-exec')).to!, /register/, 'no longer connected');
});

test('an email is optional at registration, and a given one reaches the new account', async () => {
  const id = await addEmployee('E2101', 'Kamala Silva'), visitor = new Browser();
  assert.equal((await visitor.send('POST', '/auth/register', { ...details, employeeNo: 'E2101', email: 'not-an-email' })).status, 422);
  assert.equal((await visitor.send('POST', '/auth/register', { ...details, employeeNo: 'E2101', email: 'Kamala@Example.test' })).status, 200);
  assert.equal((await visitor.send('POST', '/auth/register', { ...details, employeeNo: 'E2102', email: '' })).status, 200, 'an empty email is fine');
  const hr = await as('hr'), rows = (await hr.call('GET', '/registrations')).data, r = rows.find((x: any) => x.employeeNo === 'E2101');
  assert.equal(r.email, 'kamala@example.test');
  assert.equal(rows.find((x: any) => x.employeeNo === 'E2102').email, null);
  assert.equal((await hr.call('POST', `/registrations/${r.id}/approve`, { employeeId: id, username: 'E2101' })).status, 204);
  assert.equal((await c.users.findOne({ nameKey: 'e2101' }))!.email, 'kamala@example.test');
});
