// Thin wrappers around node:crypto. No custom primitives.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from '../config/config.ts';

/** Everything that depends on APP_KEY. Changing the key needs "npm run key:rotate" (docs/security.md). */
export function keysFrom(appKey: string) {
  const subkey = (info: string) => Buffer.from(hkdfSync('sha256', Buffer.from(appKey, 'base64'), '', info, 32));
  const encKey = subkey('gpms-field-encryption'), auditKey = subkey('gpms-audit-chain');
  return {
    auditHmac: (s: string) => createHmac('sha256', auditKey).update(s).digest('hex'),
    encrypt(plain: string) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', encKey, iv);
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
    },
    decrypt(enc: string) {
      const b = Buffer.from(enc, 'base64');
      const d = createDecipheriv('aes-256-gcm', encKey, b.subarray(0, 12), { authTagLength: 16 });
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    },
  };
}
export const { auditHmac, encrypt, decrypt } = keysFrom(config.APP_KEY);

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const sha256url = (s: string) => createHash('sha256').update(s).digest('base64url');

const scryptAsync = promisify<string, Buffer, number, object, Buffer>(scrypt as any);
const N = 2 ** 15, r = 8, p = 1;
export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const h = await scryptAsync(pw.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 2 ** 27 });
  return ['scrypt', N, r, p, salt.toString('base64'), h.toString('base64')].join('$');
}
const dummyHash = hashPassword(randomToken());
/** Always does the full work, even for unknown accounts, so timing does not reveal which usernames exist. */
export async function verifyPassword(pw: string, stored?: string | null) {
  const [, n, rr, pp, salt, hash] = (stored ?? (await dummyHash)).split('$');
  const expected = Buffer.from(hash, 'base64');
  const got = await scryptAsync(pw.normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length, { N: +n, r: +rr, p: +pp, maxmem: 2 ** 27 });
  return timingSafeEqual(got, expected) && !!stored;
}
export const safeEqual = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

// TOTP (RFC 6238, SHA-1, 30 s, 6 digits) for authenticator apps.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret() {
  return [...randomBytes(32)].map((b) => B32[b & 31]).join('');
}
export function totpCode(secret: string, step: number) {
  let bits = '';
  for (const ch of secret) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', key).update(msg).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Returns the matched time step (store it: a code must not be accepted twice) or 0. */
export function verifyTotp(secret: string, code: string, lastStep: number) {
  const now = Math.floor(Date.now() / 30_000);
  for (const s of [now, now - 1, now + 1]) if (s > lastStep && safeEqual(totpCode(secret, s), code)) return s;
  return 0;
}
