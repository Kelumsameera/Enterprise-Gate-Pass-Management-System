// Devices that want short messages while the app is closed.
import type { PushInfo } from '../../../shared/api.ts';
import { z } from 'zod';
import { config } from '../config/config.ts';
import { c, nextId } from '../database/db.ts';
import { route } from '../middleware/route.ts';
import { knownEndpoint, pushConfigured } from '../services/push.ts';
import { encrypt, sha256 } from '../utils/crypto.ts';
import { conflict, invalid } from '../utils/errors.ts';

const MOST = 10;
const endpoint = z.string().max(1000);
const bytes = (n: number) => z.string().max(200).refine((s) => Buffer.from(s, 'base64url').length === n);

route('GET /push', {
  summary: 'Whether push messages are available, the public key for the browser, and my devices as hashes of their addresses',
  handler: async ({ user }): Promise<PushInfo> => ({ available: pushConfigured(), key: config.VAPID_PUBLIC_KEY || null, devices: (await c.push_devices.find({ userId: user.id }, { projection: { endpointHash: 1 } }).toArray()).map((d) => d.endpointHash) }),
});
route('POST /push', {
  summary: 'Send short messages to this browser while I am signed in', body: z.object({ endpoint, p256dh: bytes(65), auth: bytes(16) }),
  handler: async ({ user, body: b, res, req }) => {
    if (!pushConfigured()) throw conflict('Push messages are not set up on this system.');
    if (!knownEndpoint(b.endpoint)) throw invalid('This browser is not supported for push messages.');
    const endpointHash = sha256(b.endpoint), set = { userId: user.id, sessionId: res.locals.session.id, dataEnc: encrypt(JSON.stringify(b)), userAgent: (req.get('user-agent') ?? '').slice(0, 300), createdAt: new Date() };
    // A shared device belongs to whoever turned it on last.
    if (!(await c.push_devices.updateOne({ endpointHash }, { $set: set })).matchedCount) await c.push_devices.insertOne({ _id: await nextId('push_devices'), endpointHash, ...set }).catch((e) => { if (e.code !== 11000) throw e; });
    const old = await c.push_devices.find({ userId: user.id }, { projection: { _id: 1 } }).sort({ createdAt: -1 }).skip(MOST).toArray();
    if (old.length) await c.push_devices.deleteMany({ _id: { $in: old.map((d) => d._id) } });
  },
});
route('POST /push/here', {
  summary: 'Called after signing in on a browser that has push messages. Another person\'s messages stop here.', body: z.object({ endpoint }),
  handler: async ({ user, body: b, res }) => {
    const endpointHash = sha256(b.endpoint), mine = await c.push_devices.updateOne({ endpointHash, userId: user.id }, { $set: { sessionId: res.locals.session.id } });
    if (!mine.matchedCount) await c.push_devices.deleteOne({ endpointHash });
    return { on: mine.matchedCount > 0 };
  },
});
route('POST /push/off', {
  summary: 'Stop push messages on this browser', body: z.object({ endpoint }),
  handler: async ({ user, body: b }) => { await c.push_devices.deleteOne({ endpointHash: sha256(b.endpoint), userId: user.id }); },
});
