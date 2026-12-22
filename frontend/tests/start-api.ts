// Rebuilds the local test database, adds the demonstration accounts and starts the real API for browser tests.
import { createECDH } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownerClient, ownerDb, prepare } from '../../backend/tests/database.ts';

// Google is replaced: the browser test hands the nonce over as the code. Nothing leaves the computer.
const vapid = createECDH('prime256v1');
vapid.generateKeys();
const real = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  if (String(url).startsWith('https://fcm.googleapis.com/')) return new Response(null, { status: 201 });
  if (String(url) !== 'https://oauth2.googleapis.com/token') return real(url, init);
  const [nonce, sub] = init.body.get('code').split('|'), claims = { iss: 'https://accounts.google.com', aud: 'browser-test', exp: Date.now() / 1000 + 600, nonce, sub, email: `${sub}@example.test`, email_verified: true, name: 'Dev New Person' };
  return Response.json({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x` });
}) as typeof fetch;
await prepare({ VAPID_PUBLIC_KEY: vapid.getPublicKey('base64url'), VAPID_PRIVATE_KEY: vapid.getPrivateKey('base64url'), VAPID_SUBJECT: 'mailto:it@example.test', GOOGLE_CLIENT_ID: 'browser-test', GOOGLE_CLIENT_SECRET: 'browser-test', PORT: process.env.TEST_API_PORT ?? '4100', APP_URL: `http://localhost:${process.env.TEST_WEB_PORT ?? '3100'}`, STORAGE_DIR: join(tmpdir(), 'gpms-e2e' + (process.env.TEST_WEB_PORT ?? '')), TRUST_PROXY: '1' });
await ownerDb.collection('system_settings').updateOne({ _id: 'gate.min_seconds_between_movements' as any }, { $set: { value: 0 } });
await (await import('../../backend/seeds/dev.ts')).seedDev();
await ownerClient.close();
await import('../../backend/src/server.ts');
// Six browsers sign in from one address, far more often than people do. The limits themselves are tested by the backend tests.
const { resetLimits } = await import('../../backend/src/middleware/rate-limit.ts');
setInterval(() => void resetLimits().catch(() => {}), 20_000);
