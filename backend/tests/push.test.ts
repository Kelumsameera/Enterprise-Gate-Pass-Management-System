// Push messages: the encryption standard's own example, who gets a message, and when a device stops getting any.
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHmac, createPublicKey, hkdfSync, randomBytes, verify as check } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import { as, base, c, Client, close, db, jobs, resetLimits, setUser, submitted } from './helpers.ts';
const { config } = await import('../src/config/config.ts');
const { knownEndpoint, seal } = await import('../src/services/push.ts');
const { emit } = await import('../src/services/events.ts');

const real = globalThis.fetch, calls: { url: string; headers: any; body: Buffer }[] = [];
let answer = 201;
globalThis.fetch = (async (url: any, init: any) => {
  if (String(url).startsWith(base())) return real(url, init);
  calls.push({ url: String(url), headers: init.headers, body: Buffer.from(init.body) });
  return new Response(null, { status: answer });
}) as typeof fetch;
const server = createECDH('prime256v1');
server.generateKeys();
Object.assign(config, { VAPID_PUBLIC_KEY: server.getPublicKey('base64url'), VAPID_PRIVATE_KEY: server.getPrivateKey('base64url'), VAPID_SUBJECT: 'mailto:it@example.test' });
after(async () => { globalThis.fetch = real; await close(); });
beforeEach(() => { resetLimits(); calls.length = 0; answer = 201; });

const browser = (n: string) => { const key = createECDH('prime256v1'), auth = randomBytes(16); key.generateKeys(); return { key, auth, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + n, p256dh: key.getPublicKey('base64url'), auth: auth.toString('base64url') } }; };
/** What a browser does with a message (RFC 8291). */
function unseal(b: Buffer, key: ReturnType<typeof createECDH>, auth: Buffer) {
  const salt = b.subarray(0, 16), from = b.subarray(21, 21 + b[20]), data = b.subarray(21 + b[20]);
  const prk = createHmac('sha256', auth).update(key.computeSecret(from)).digest(), ikm = createHmac('sha256', prk).update(Buffer.concat([Buffer.from('WebPush: info\0'), key.getPublicKey(), from, Buffer.from([1])])).digest();
  const d = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16)), Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12)));
  d.setAuthTag(data.subarray(-16));
  const text = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  assert.equal(text.at(-1), 2, 'last record');
  return text.subarray(0, -1).toString();
}
const tell = async (who: string, type = 'PASS_ISSUED') => { const id = (await c.users.findOne({ username: who }))!._id; await emit(db, type as any, [id], { passNo: 'EMP-1', link: '/passes/1' }); await jobs.processEvents(); await jobs.sendPushes(); return (await c.notifications.findOne({ userId: id }, { sort: { _id: -1 } }))!; };

test('the encryption gives the result printed in the standard (RFC 8291, appendix A)', () => {
  const out = seal('When I grow up, I want to be a watermelon', { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
  assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('a device gets the title only, signed by this system, and only addresses of browser makers are accepted', async () => {
  const u = await as('employee'), b = browser('one');
  for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://evil.test/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.test/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x']) {
    assert.equal(knownEndpoint(bad), false, bad);
    assert.equal((await u.call('POST', '/push', { ...b.body, endpoint: bad })).status, 422);
  }
  await u.ok('POST', '/push', b.body);
  assert.ok(!JSON.stringify(await c.push_devices.findOne({})).includes('fcm.googleapis.com'), 'the address is stored encrypted');
  const n = await tell('employee');
  assert.equal(n.push.status, 'SENT');
  assert.equal(calls.length, 1);
  const m = JSON.parse(unseal(calls[0].body, b.key, b.auth));
  assert.deepEqual(m, { title: n.title, link: '/passes/1', tag: String(n._id) });
  const [, token, k] = /^vapid t=(.+), k=(.+)$/.exec(calls[0].headers.Authorization)!, [head, claims, sig] = token.split('.'), pub = Buffer.from(k, 'base64url');
  assert.ok(check('sha256', Buffer.from(`${head}.${claims}`), { key: createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } }), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url').toString()).aud, 'https://fcm.googleapis.com');

  await jobs.sendPushes();
  assert.equal(calls.length, 1, 'sent once');
  await tell('employee', 'GATE_MOVEMENT');
  await tell('hr');
  assert.equal(calls.length, 1, 'not for every gate movement, and not for other people');
  await submitted(); // the approver has no device
  await jobs.processEvents(); await jobs.sendPushes();
  assert.ok(calls.every((x) => x.url.endsWith('/one')));
});

test('a busy push service is tried again; an address that is gone is forgotten', async () => {
  answer = 503;
  let n = await tell('employee');
  assert.equal(n.push.status, 'PENDING');
  answer = 201;
  await c.notifications.updateOne({ _id: n._id }, { $set: { 'push.nextAttemptAt': new Date(0) } });
  await jobs.sendPushes();
  assert.equal((await c.notifications.findOne({ _id: n._id }))!.push.status, 'SENT');
  answer = 410;
  n = await tell('employee');
  assert.equal(n.push.status, 'SKIPPED');
  assert.equal(await c.push_devices.countDocuments({}), 0);
});

test('messages stop when the person signs out, is signed out, is suspended, or someone else uses the browser', async () => {
  const fresh = async (name: string) => { const x = new Client(); await x.login(name); return x; };
  const one = await fresh('employee'), b = browser('shared');
  await one.ok('POST', '/push', b.body);
  await one.ok('POST', '/auth/logout');
  assert.equal(await c.push_devices.countDocuments({}), 0, 'signing out');

  const two = await fresh('employee'), id = (await two.ok('GET', '/auth/sessions')).find((s: any) => s.current).id;
  await two.ok('POST', '/push', b.body);
  await (await fresh('employee')).ok('DELETE', `/auth/sessions/${id}`);
  await tell('employee');
  assert.equal(calls.length, 0, 'signed out from another device');

  const three = await fresh('employee');
  await three.ok('POST', '/push', b.body);
  await setUser('employee', { status: 'SUSPENDED' });
  await tell('employee');
  await setUser('employee', { status: 'ACTIVE' });
  assert.equal(calls.length, 0, 'suspended');

  const next = await fresh('hr');
  assert.deepEqual(await next.ok('POST', '/push/here', { endpoint: b.body.endpoint }), { on: false });
  await tell('employee');
  assert.equal(calls.length, 0, 'the browser is used by someone else now');
});

test('without keys nothing is offered or sent', async () => {
  const keys = { VAPID_PUBLIC_KEY: config.VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY: config.VAPID_PRIVATE_KEY };
  Object.assign(config, { VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' });
  try {
    const u = await as('employee');
    assert.deepEqual(await u.ok('GET', '/push'), { available: false, key: null, devices: [] });
    assert.equal((await u.call('POST', '/push', browser('x').body)).status, 409);
    assert.equal((await tell('employee')).push, undefined);
  } finally { Object.assign(config, keys); }
});
