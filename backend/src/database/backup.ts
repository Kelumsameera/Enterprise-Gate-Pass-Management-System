// Encrypted backup of the whole database, uploaded files included. Reads only, and shows one moment in time.
//   npm run db:backup                                        writes a file into BACKUP_DIR
//   npm run db:restore -- <file> --target <database name>    fills an EMPTY database, never overwrites
// Needs BACKUP_KEY (32 random bytes, base64). Keep it and APP_KEY apart from the backups: without them a backup is useless.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { createGunzip, createGzip } from 'node:zlib';
import { BSON, type Document } from 'mongodb';
import { DATABASES } from '../config/config.ts';
import { auditHmac } from '../utils/crypto.ts';
import { c, client, database } from './db.ts';

const MAGIC = Buffer.from('GPMSBK1\n'), START = MAGIC.length + 12, TAG = 16;
const stop = (message: string): never => { throw new Error(message); };
const key = Buffer.from(process.env.BACKUP_KEY ?? '', 'base64');
/** Short-lived records. Restoring old sessions or password links would be unsafe. */
const SKIP = ['sessions', 'password_tokens', 'rate_limits', 'leases', 'live_events', 'system_status']; // system_status: written after the snapshot, and a restored copy must not show old checks as current
/** Too large for one snapshot. Stored files never change, so reading them afterwards gives the same result. */
const LATER = ['files.chunks'];

async function* contents() {
  const frame = (name: string, bson: Uint8Array) => Buffer.concat([Buffer.from([name.length]), Buffer.from(name), bson]);
  const collections: Document[] = [], counts: Record<string, number> = {};
  for (const { name, options } of (await database.listCollections({ type: 'collection' }).toArray()) as any[])
    if (!name.startsWith('system.')) collections.push({ name, options, indexes: (await database.collection(name).indexes()).filter((i) => i.name !== '_id_') });
  yield frame('', BSON.serialize({ database: database.databaseName, at: new Date(), appKey: auditHmac('backup'), collections }));
  const names = collections.map((x) => x.name).filter((n) => !SKIP.includes(n));
  const session = client.startSession({ snapshot: true });
  try {
    for (const n of [...names.filter((x) => !LATER.includes(x)), ...names.filter((x) => LATER.includes(x))]) {
      counts[n] = 0;
      for await (const raw of database.collection(n).find({}, { raw: true, batchSize: 2000, ...(!LATER.includes(n) && { session }) })) { counts[n]++; yield frame(n, raw as unknown as Uint8Array); }
    }
  } finally { await session.endSession(); }
  yield frame('', BSON.serialize({ counts }));
}

/** Yields [collection, document bytes]. A changed or incomplete file fails before the last one. */
async function* read(file: string): AsyncGenerator<[string, Buffer]> {
  const size = (await stat(file)).size, h = await open(file), head = Buffer.alloc(START), tag = Buffer.alloc(TAG);
  await h.read(head, 0, START, 0);
  await h.read(tag, 0, TAG, Math.max(0, size - TAG));
  await h.close();
  if (size < START + TAG || !head.subarray(0, MAGIC.length).equals(MAGIC)) stop('This is not a backup file of this system.');
  const decipher = createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length)).setAuthTag(tag), unzip = createGunzip();
  let failure: unknown;
  const done = pipeline(createReadStream(file, { start: START, end: size - TAG - 1 }), decipher, unzip).catch((e) => { failure = e; });
  let b = Buffer.alloc(0);
  try {
    for await (const chunk of unzip) {
      b = b.length ? Buffer.concat([b, chunk]) : chunk;
      while (b.length) {
        const at = 1 + b[0];
        if (b.length < at + 4 || b.length < at + b.readInt32LE(at)) break;
        const end = at + b.readInt32LE(at);
        yield [b.subarray(1, at).toString(), b.subarray(at, end)];
        b = b.subarray(end);
      }
    }
  } catch (e) { failure = e; }
  await done;
  if (failure || b.length) stop('The backup is damaged, or BACKUP_KEY is not the key it was made with. Nothing was restored.');
}
/** Reads the whole file once, so nothing is ever restored from a damaged one. */
async function verify(file: string) {
  const counts: Record<string, number> = {};
  let first: any, last: any;
  for await (const [n, bson] of read(file)) if (n) counts[n] = (counts[n] ?? 0) + 1; else if (first) last = BSON.deserialize(bson); else first = BSON.deserialize(bson);
  const expected = Object.fromEntries(Object.entries(last?.counts ?? {}).filter(([, n]) => n));
  if (!last || !isDeepStrictEqual({ ...counts }, expected)) stop('The backup is incomplete.');
  return { ...first, counts };
}
const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, n) => a + n, 0);

async function backup() {
  const dir = resolve(import.meta.dirname, '../../..', process.env.BACKUP_DIR || 'backups');
  const file = join(dir, `${database.databaseName}-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.gpms`), part = file + '.part';
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  try {
    await pipeline(contents, createGzip(), cipher, async function* (source) { yield Buffer.concat([MAGIC, iv]); yield* source; yield cipher.getAuthTag(); }, createWriteStream(part, { mode: 0o600 }));
    const { counts } = await verify(part);
    await rename(part, file);
    console.log(`Backup complete and checked: ${file} (${total(counts)} records)`);
    // System health shows when the last checked backup was made. The file name stays on this machine only.
    await c.system_status.updateOne({ _id: 'backup' }, { $set: { at: new Date(), records: total(counts) } }, { upsert: true });
  } catch (e) { await rm(part, { force: true }); throw e; }
  const days = Number(process.env.BACKUP_KEEP_DAYS || 0);
  // Old backup files of this database only, and only if a number of days was set.
  if (days > 0) for (const f of await readdir(dir)) if (f.startsWith(database.databaseName + '-') && /-\d{14}\.gpms$/.test(f) && Date.now() - (await stat(join(dir, f))).mtimeMs > days * 86_400_000) await rm(join(dir, f));
}

async function restore(file: string, target: string | undefined) {
  if (!target) stop('Name the empty database to fill: --target <database name>');
  const info = await verify(resolve(process.env.INIT_CWD ?? '.', file)), to = client.db(target);
  if (target === DATABASES.production && info.database !== target) stop(`This backup comes from ${info.database}. Only production backups can be restored into the production database.`);
  const have = (await to.listCollections({}, { nameOnly: true }).toArray()).map((x) => x.name);
  for (const n of have) if (!n.startsWith('system.') && (await to.collection(n).findOne())) stop(`Refusing: ${target} already has records (${n}). Nothing was changed.`);
  for (const { name, options } of info.collections) if (!have.includes(name)) await to.createCollection(name, options);
  let batch: Document[] = [], current = '';
  const flush = async () => { if (batch.length) await to.collection(current).insertMany(batch, { ordered: false, bypassDocumentValidation: false }); batch = []; };
  let bytes = 0;
  for await (const [n, bson] of read(resolve(process.env.INIT_CWD ?? '.', file))) {
    if (n !== current || batch.length >= 1000 || bytes > 16e6) { await flush(); current = n; bytes = 0; }
    // Number types are kept exactly as stored.
    if (n) { batch.push(BSON.deserialize(bson, { promoteValues: false })); bytes += bson.length; }
  }
  for (const { name, indexes } of info.collections) if (indexes.length) await to.collection(name).createIndexes(indexes.map(({ v: _v, ...i }: any) => i));
  for (const [n, want] of Object.entries(info.counts)) { const got = await to.collection(n).countDocuments(); if (got !== want) stop(`${n}: ${got} of ${want} records arrived. Do not use this database.`); }
  console.log(`Restored ${total(info.counts)} records from ${info.at.toISOString()} into ${target}. Everyone must sign in again.`);
  if (info.appKey !== auditHmac('backup')) console.log('WARNING: this APP_KEY is not the one the backup was made with. Encrypted fields, QR codes and the audit check need the original APP_KEY.');
}

try {
  if (key.length !== 32) stop('Set BACKUP_KEY to 32 random bytes, base64:  node -e "console.log(crypto.randomBytes(32).toString(\'base64\'))"');
  const { positionals: [command, file], values } = parseArgs({ allowPositionals: true, options: { target: { type: 'string' } } });
  if (command === 'restore') await restore(file ?? stop('Name the backup file.'), values.target);
  else await backup();
} catch (e: any) { console.error(e.message); process.exitCode = 1; }
await client.close();
