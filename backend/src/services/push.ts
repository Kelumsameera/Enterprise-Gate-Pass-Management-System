// Web push: short messages on a phone or computer while the app is closed. Optional: off without VAPID keys.
// Standards: RFC 8030 (push), RFC 8291 and 8188 (encryption), RFC 8292 (VAPID). Only node:crypto is used.
import { createCipheriv, createECDH, createHmac, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';
import { config } from '../config/config.ts';

export interface Subscription { endpoint: string; p256dh: string; auth: string }
export const pushConfigured = () => !!config.VAPID_PRIVATE_KEY;

/** Browsers get their address from their maker. Anything else could make this server call a stranger or our own network. */
const MAKERS = /^(fcm\.googleapis\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com|([\w-]+\.)*push\.apple\.com)$/;
export function knownEndpoint(endpoint: string) {
  const u = URL.canParse(endpoint) ? new URL(endpoint) : null;
  return !!u && u.protocol === 'https:' && !u.port && !u.username && MAKERS.test(u.hostname);
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const raw = (s: string) => Buffer.from(s, 'base64url');

/** Encrypts for one browser (aes128gcm, one record). The push service cannot read it. A fixed salt and key are for tests only. */
export function seal(text: string, s: Pick<Subscription, 'p256dh' | 'auth'>, salt = randomBytes(16), privateKey?: Buffer) {
  const own = createECDH('prime256v1');
  if (privateKey) own.setPrivateKey(privateKey); else own.generateKeys();
  const from = own.getPublicKey(), to = raw(s.p256dh);
  const prk = createHmac('sha256', raw(s.auth)).update(own.computeSecret(to)).digest();
  const ikm = createHmac('sha256', prk).update(Buffer.concat([Buffer.from('WebPush: info\0'), to, from, Buffer.from([1])])).digest();
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16)), nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const c = createCipheriv('aes-128-gcm', key, nonce), size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([from.length]), from, c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
}

/** Proves to the push service who is sending. */
export function vapid(endpoint: string, now = Date.now()) {
  const pub = raw(config.VAPID_PUBLIC_KEY), key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33, 65)), d: config.VAPID_PRIVATE_KEY } });
  const body = `${b64('{"typ":"JWT","alg":"ES256"}')}.${b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: config.VAPID_SUBJECT }))}`;
  return `vapid t=${body}.${b64(sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }))}, k=${config.VAPID_PUBLIC_KEY}`;
}

/** gone: the browser gave up this address. retry: worth trying again later. */
export async function push(s: Subscription, message: { title: string; link: string | null; tag: string }): Promise<'sent' | 'gone' | 'retry' | 'refused'> {
  if (!knownEndpoint(s.endpoint)) return 'gone';
  const r = await fetch(s.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), body: new Uint8Array(seal(JSON.stringify(message), s)),
    headers: { Authorization: vapid(s.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '14400', Urgency: 'high' } }).catch(() => null);
  if (!r || r.status === 429 || r.status >= 500) return 'retry';
  return r.ok ? 'sent' : r.status === 404 || r.status === 410 ? 'gone' : 'refused';
}
