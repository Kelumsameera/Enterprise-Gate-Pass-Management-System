// Email through Microsoft 365, with a stand-in for Microsoft. Nothing leaves the computer.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

Object.assign(process.env, { MICROSOFT_TENANT_ID: 'tenant-1', MICROSOFT_CLIENT_ID: 'app-1', MICROSOFT_CLIENT_SECRET: 'very-secret', TEST_SMTP_URL: 'smtp://127.0.0.1:1?tls=off' });
const real = globalThis.fetch, signIns: URLSearchParams[] = [], sent: { url: string; headers: any; mime: string }[] = [];
let answer: { status: number; body?: object } = { status: 202 }, signIn: { status: number; body: object } | null = null;
globalThis.fetch = (async (url: any, init: any) => {
  const u = String(url);
  if (u === 'https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token') {
    signIns.push(init.body);
    return signIn ? Response.json(signIn.body, { status: signIn.status }) : Response.json({ access_token: `token-${signIns.length}`, expires_in: 3599 });
  }
  if (u.startsWith('https://graph.microsoft.com/')) {
    sent.push({ url: u, headers: init.headers, mime: Buffer.from(init.body, 'base64').toString('utf8') });
    return answer.body ? Response.json(answer.body, { status: answer.status }) : new Response(null, { status: answer.status });
  }
  assert.ok(u.startsWith('http://127.0.0.1:'), 'unexpected address ' + u);
  return real(url, init);
}) as typeof fetch;
const { as, c, close, jobs, setUser, submitted } = await import('./helpers.ts');
const { sendMail } = await import('../src/services/mail.ts');
after(close);
const latest = async () => (await c.notifications.findOne({ email: { $ne: null } }, { sort: { _id: -1 } }))!.email;

test('approval email: refused, retried, then sent from the configured mailbox', async () => {
  await setUser('executive', { email: 'approver@example.test' });
  await submitted('employee');
  while (await jobs.processEvents());
  answer = { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } } };
  await jobs.sendEmails();
  assert.equal((await latest()).status, 'PENDING');
  assert.match((await latest()).lastError, /403 ErrorAccessDenied/);
  answer = { status: 202 };
  await c.notifications.updateMany({ email: { $ne: null } }, { $set: { 'email.nextAttemptAt': new Date() } });
  await jobs.sendEmails();
  assert.equal((await latest()).status, 'SENT');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].url, 'https://graph.microsoft.com/v1.0/users/gpms%40example.test/sendMail');
  assert.deepEqual([sent[0], sent[1]].map((s) => s.headers.authorization), ['Bearer token-1', 'Bearer token-2'], 'signs in again after a refusal');
  assert.equal(sent[1].headers['content-type'], 'text/plain');
  assert.match(sent[1].mime, /From: Gate Pass System <gpms@example\.test>\r\nTo: approver@example\.test/);
  assert.match(sent[1].mime, /Message-ID: <gpms-\d+@gpms\.test>/i);
  assert.deepEqual(Object.fromEntries(signIns[0]), { client_id: 'app-1', client_secret: 'very-secret', scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' });
});

test('one sign-in serves many messages, also in Sinhala', async () => {
  const before = signIns.length;
  await sendMail('a@example.test', 'අනුමැතිය', 'ගේට් පාස්');
  await sendMail('b@example.test', 'Two', 'Text');
  assert.equal(signIns.length, before);
  assert.match(sent.at(-2)!.mime, new RegExp(Buffer.from('අනුමැතිය').toString('base64').slice(0, 12)));
});

test('a failed sign-in shows its code, never the secret', async () => {
  answer = { status: 401, body: { error: { code: 'InvalidAuthenticationToken', message: 'Expired' } } };
  await assert.rejects(sendMail('a@example.test', 'x', 'x'), { code: 'InvalidAuthenticationToken' });
  answer = { status: 202 };
  signIn = { status: 401, body: { error: 'invalid_client', error_description: 'AADSTS7000222: The provided client secret keys are expired.' } };
  await assert.rejects(sendMail('a@example.test', 'x', 'x'), (e: any) => e.code === 'AADSTS7000222' && !e.message.includes('very-secret'));
  await setUser('admin', { email: 'admin@example.test' });
  const r = await (await as('admin')).call('POST', '/settings/test-email');
  assert.equal(r.status, 502);
  assert.match(r.error.message, /AADSTS7000222/);
  signIn = null;
  assert.equal((await (await as('admin')).ok('POST', '/settings/test-email')).sentTo, 'admin@example.test');
});
