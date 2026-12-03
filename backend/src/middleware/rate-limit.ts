import { c } from '../database/db.ts';
import { AppError } from '../utils/errors.ts';

const tooMany = () => new AppError(429, 'RATE_LIMITED', 'Too many requests. Please wait and try again.');
// Fixed-window counters in this server's memory, for high-volume limits.
const hits = new Map<string, { n: number; until: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (v.until < now) hits.delete(k);
}, 60_000).unref();

export function limit(key: string, max: number, seconds: number) {
  const now = Date.now();
  let h = hits.get(key);
  if (!h || h.until < now) hits.set(key, (h = { n: 0, until: now + seconds * 1000 }));
  if (++h.n > max) throw tooMany();
}
/** Counted in the database, so it holds across all servers. Used for sign-in and passwords. */
export async function sharedLimit(key: string, max: number, seconds: number) {
  const window = Math.floor(Date.now() / 1000 / seconds);
  const r = await c.rate_limits.findOneAndUpdate({ _id: `${key}|${window}` }, { $inc: { n: 1 }, $setOnInsert: { expiresAt: new Date((window + 2) * seconds * 1000) } }, { upsert: true, returnDocument: 'after' });
  if (r!.n > max) throw tooMany();
}
export async function resetLimits() {
  hits.clear();
  await c.rate_limits.deleteMany({});
}
