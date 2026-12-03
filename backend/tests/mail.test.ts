// Email delivery against a small SMTP server inside this test. Nothing leaves the computer.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { after, test } from 'node:test';

const inbox: string[] = [];
let refuse = 0;
const server = createServer((s) => {
  let data = '', body = false;
  s.write('220 test\r\n');
  s.on('error', () => {});
  s.on('data', (d) => {
    data += d;
    for (let i; (i = data.indexOf(body ? '\r\n.\r\n' : '\r\n')) >= 0;) {
      const line = data.slice(0, i);
      data = data.slice(i + (body ? 5 : 2));
      if (body) { inbox.push(line); body = false; s.write('250 ok\r\n'); }
      else if (/^RCPT/i.test(line) && refuse > 0) { refuse--; s.write('451 try later\r\n'); }
      else if (/^DATA/i.test(line)) { body = true; s.write('354 go\r\n'); }
      else if (/^QUIT/i.test(line)) s.end('221 bye\r\n');
      else s.write('250 ok\r\n');
    }
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
process.env.TEST_SMTP_URL = `smtp://127.0.0.1:${(server.address() as any).port}?tls=off`;
const { as, c, close, jobs, setUser, submitted } = await import('./helpers.ts');
const { smtpOptions } = await import('../src/services/mail.ts');
after(async () => { await close(); server.close(); });

test('approval email: failure is recorded and retried, then sent exactly once', async () => {
  await setUser('executive', { email: 'approver@example.test' });
  await submitted('employee');
  while (await jobs.processEvents());
  refuse = 1;
  await jobs.sendEmails();
  const row = async () => (await c.notifications.findOne({ email: { $ne: null } }, { sort: { _id: -1 } }))!.email;
  assert.equal(inbox.length, 0);
  assert.deepEqual([(await row()).status, (await row()).attempts], ['PENDING', 1]);
  assert.match((await row()).lastError, /451/);
  assert.equal((await (await as('admin')).ok('GET', '/health')).failures.length, 1, 'visible to administrators');
  await jobs.sendEmails();
  assert.equal(inbox.length, 0, 'waits before retrying');
  await c.notifications.updateMany({ email: { $ne: null } }, { $set: { 'email.nextAttemptAt': new Date() } });
  await jobs.sendEmails();
  await jobs.sendEmails();
  assert.equal(inbox.length, 1);
  assert.match(inbox[0], /From: Gate Pass System <gpms@example\.test>/);
  assert.match(inbox[0], /Message-ID: <gpms-\d+@gpms\.test>/i);
  assert.equal((await row()).status, 'SENT');
});

test('test email: administrators only, only to their own address', async () => {
  assert.equal((await (await as('employee')).call('POST', '/settings/test-email')).status, 403);
  const admin = await as('admin');
  assert.equal((await admin.call('POST', '/settings/test-email')).status, 422, 'no address yet');
  await setUser('admin', { email: 'admin@example.test' });
  assert.equal((await admin.ok('POST', '/settings/test-email')).sentTo, 'admin@example.test');
  refuse = 1;
  assert.equal((await admin.call('POST', '/settings/test-email')).status, 502);
});

test('unencrypted mail connections are refused unless switched off on purpose', () => {
  assert.equal(smtpOptions('smtp://u:p%40ss@mail.example:587').requireTLS, true);
  assert.deepEqual(smtpOptions('smtp://u:p%40ss@mail.example:587').auth, { user: 'u', pass: 'p@ss' });
  assert.deepEqual([smtpOptions('smtps://mail.example').secure, smtpOptions('smtps://mail.example').port], [true, 465]);
});
