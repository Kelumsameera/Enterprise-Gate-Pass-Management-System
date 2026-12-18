// Official MongoDB driver, one shared client per process.
import { MongoClient, type AnyClientBulkWriteModel, type ClientSession, type Document } from 'mongodb';
import { config } from '../config/config.ts';

export const client = new MongoClient(config.MONGODB_URI, {
  appName: 'gpms', maxPoolSize: 30, waitQueueTimeoutMS: 8000, serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000, socketTimeoutMS: 45_000,
  retryWrites: true, writeConcern: { w: 'majority' }, readConcern: { level: 'majority' },
});
export let connections = 0;
client.on('connectionCreated', () => { connections++; }).on('connectionClosed', () => { connections--; });
export const database = client.db(config.dbName);

export const COLLECTIONS = ['departments', 'employees', 'users', 'account_requests', 'roles', 'permissions', 'sessions', 'password_tokens', 'gates', 'vehicles', 'workflows', 'pass_reasons', 'gate_passes',
  'gate_movements', 'gate_verifications', 'approval_delegations', 'attachments', 'security_incidents', 'app_events', 'live_events', 'notifications', 'notification_templates',
  'system_settings', 'audit_logs', 'audit_seals', 'audit_anchors', 'retention_policies', 'legal_holds', 'counters', 'leases', 'rate_limits', 'saved_items', 'push_devices', 'database_migrations', 'system_status'] as const;
export type Name = (typeof COLLECTIONS)[number];
/** Documents keep the numeric ids of the original system in _id; row() renames it to id for the API. */
export const c = Object.fromEntries(COLLECTIONS.map((n) => [n, database.collection<any>(n)])) as Record<Name, ReturnType<typeof database.collection<any>>>;
export const row = ({ _id, ...d }: any) => ({ id: _id, ...d });

const ns = (n: string) => `${config.dbName}.${n}`;
/** A unit of work. Pass `t.o` to every driver call. Inserts and saved documents are sent together when the work ends. */
export class Tx {
  o: { session?: ClientSession };
  private inserts: AnyClientBulkWriteModel<Document>[] = [];
  private saves = new Map<any, Name>();
  constructor(session?: ClientSession) { this.o = session ? { session } : {}; }
  async add(name: Name, document: any) {
    if (this.o.session) this.inserts.push({ namespace: ns(name), name: 'insertOne', document });
    else await c[name].insertOne(document);
  }
  /** Writes the whole document back at the end. Two transactions saving one document conflict, and the later one runs again. */
  save(name: Name, document: any) { this.saves.set(document, name); }
  async flush() {
    const saves = [...this.saves].map(([d, n]): AnyClientBulkWriteModel<Document> => ({ namespace: ns(n), name: 'replaceOne', filter: { _id: d._id }, replacement: d }));
    const models = [...saves, ...this.inserts];
    if (models.length) await client.bulkWrite(models, { ...this.o, ordered: true }).catch((e) => {
      const write = e.writeErrors && [...e.writeErrors.values()][0];
      // The original error carries the label that makes a conflicting transaction run again.
      throw e.cause ?? (write ? Object.assign(new Error(write.message), { code: write.code }) : e);
    });
  }
}
/** Outside a transaction. */
export const db = new Tx();

/** Runs fn in one transaction. It can run more than once, so fn must only change the database. */
export function tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> {
  return client.withSession((session) => session.withTransaction(async () => {
    const t = new Tx(session), out = await fn(t);
    await t.flush();
    return out;
  }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary' })) as Promise<T>;
}

const blocks = new Map<string, { next: number; end: number }>(), loading = new Map<string, Promise<void>>();
/** Unique numbers shared by all servers, taken outside transactions. Busy lists take them in blocks, so gaps are normal. */
export async function nextId(name: string, size = 1): Promise<number> {
  for (;;) {
    const b = blocks.get(name);
    if (b && b.next < b.end) return b.next++;
    let p = loading.get(name);
    if (!p) loading.set(name, (p = c.counters.findOneAndUpdate({ _id: name }, { $inc: { n: size } }, { upsert: true, returnDocument: 'after' })
      .then((r) => { blocks.set(name, { next: r!.n - size + 1, end: r!.n + 1 }); }).finally(() => loading.delete(name))));
    await p;
  }
}

/** Runs fn only if no other server is running it. The lease ends by itself if this server stops. */
export async function lease(name: string, seconds: number, fn: () => Promise<unknown>) {
  const owner = process.pid + '-' + Math.random();
  const until = { $dateAdd: { startDate: '$$NOW', unit: 'second', amount: seconds } };
  if (!(await c.leases.updateOne({ _id: name, $expr: { $lt: ['$until', '$$NOW'] } }, [{ $set: { owner, until } }])).matchedCount)
    try { await c.leases.insertOne({ _id: name, owner, until: new Date(Date.now() + seconds * 1000) }); } catch (e: any) { if (e.code === 11000) return false; throw e; }
  try { await fn(); } finally { await c.leases.updateOne({ _id: name, owner }, { $set: { until: new Date(0) } }); }
  return true;
}
