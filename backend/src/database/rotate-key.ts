// Moves everything that depends on APP_KEY to a new key. Stop every API server and take a backup first.
//   APP_KEY = the new key, APP_KEY_OLD = the key used until now
//   npm run key:rotate               checks everything and changes nothing
//   npm run key:rotate -- --apply    changes the records. Safe to run again after an interruption.
import type { AnyBulkWriteOperation } from 'mongodb';
import { ALL_TYPES } from '../../../shared/domain.ts';
import { FIELDS } from '../../../shared/fields.ts';
import { config } from '../config/config.ts';
import { audit, canonical } from '../services/audit.ts';
import { keysFrom } from '../utils/crypto.ts';
import { c, client, database, db, type Name } from './db.ts';

const stop = (message: string): never => { throw new Error(message); };
const PRIVATE = [...new Set(ALL_TYPES.flatMap((t) => (FIELDS[t as keyof typeof FIELDS] ?? []).filter((f) => f.kind === 'private').map((f) => `details.${f.key}`)))];
/** Every encrypted field. `list` is an array whose entries hold the value in `enc`. */
const ENCRYPTED: [from: Name, fields: string[], list?: string][] = [['users', ['mfaSecretEnc']], ['saved_items', ['dataEnc']], ['push_devices', ['dataEnc']], ['gate_passes', ['visitor.contactEnc', ...PRIVATE], 'qr']];
const at = (o: any, path: string) => path.split('.').reduce((x, k) => x?.[k], o);

export async function rotate(oldKey: string, newKey: string, apply: boolean) {
  if (Buffer.from(oldKey, 'base64').length !== 32) stop('APP_KEY_OLD must be the key used until now: 32 bytes, base64 encoded.');
  if (oldKey === newKey) stop('APP_KEY and APP_KEY_OLD are the same.');
  const before = keysFrom(oldKey), now = keysFrom(newKey), counts = { values: 0, seals: 0, anchors: 0, already: 0 };
  /** The value under the new key, or null when it already is. A value neither key opens stops everything before any change. */
  const renew = (value: string, where: string) => {
    try { now.decrypt(value); counts.already++; return null; } catch { /* still under the old key */ }
    try { const out = now.encrypt(before.decrypt(value)); counts.values++; return out; } catch { return stop(`${where} cannot be opened with either key. Nothing more was changed.`); }
  };
  const values = async (write: boolean) => {
    for (const [from, fields, list] of ENCRYPTED) {
      const or = [...fields.map((f) => ({ [f]: { $type: 'string' } })), ...(list ? [{ [`${list}.0`]: { $exists: true } }] : [])];
      let batch: AnyBulkWriteOperation<any>[] = [];
      const flush = async () => { if (write && batch.length) await c[from].bulkWrite(batch, { ordered: false }); batch = []; };
      for await (const d of c[from].find({ $or: or }, { projection: Object.fromEntries([...fields, ...(list ? [list] : [])].map((f) => [f, 1])) })) {
        const where: Record<string, any> = { _id: d._id }, set: Record<string, string> = {};
        const change = (path: string, value: unknown) => { const next = typeof value === 'string' && renew(value, `${from} ${d._id}, ${path}`); if (next) { set[path] = next; where[path] = value; } };
        for (const f of fields) change(f, at(d, f));
        if (list) (d[list] as any[]).forEach((x, i) => change(`${list}.${i}.enc`, x.enc));
        if (Object.keys(set).length) batch.push({ updateOne: { filter: where, update: { $set: set } } });
        if (batch.length >= 500) await flush();
      }
      await flush();
    }
  };
  /** The audit chain is proven with the old key and written again with the new one, so older records stay protected too. */
  const chain = async (write: boolean) => {
    const anchor = await c.audit_anchors.findOne({}, { sort: { _id: -1 } });
    if (anchor) {
      const text = `anchor|${anchor._id}|${anchor.hash}`;
      if (anchor.signature === before.auditHmac(text)) { counts.anchors++; if (write) await c.audit_anchors.updateOne({ _id: anchor._id }, { $set: { signature: now.auditHmac(text) } }); }
      else if (anchor.signature !== now.auditHmac(text)) stop('The audit anchor does not match either key. Check the audit log before changing the key.');
    }
    let a = anchor?.hash ?? '', b = a, last = anchor?._id ?? 0;
    for (;;) {
      const rows = await c.audit_seals.aggregate([{ $match: { _id: { $gt: last } } }, { $sort: { _id: 1 } }, { $limit: 2000 }, { $lookup: { from: 'audit_logs', localField: 'logId', foreignField: '_id', as: 'l' } }]).toArray();
      if (!rows.length) return;
      const batch: AnyBulkWriteOperation<any>[] = [];
      for (const r of rows) {
        const text = r.l[0] && canonical(r.l[0]);
        if (text) { a = before.auditHmac(a + '|' + text); b = now.auditHmac(b + '|' + text); }
        if (!text || r._id !== last + 1 || (r.hash !== a && r.hash !== b)) stop(`Audit record ${r.logId} does not match its seal. Find out why before changing the key: a new seal would hide it.`);
        if (r.hash === a) { counts.seals++; batch.push({ updateOne: { filter: { _id: r._id, hash: a }, update: { $set: { hash: b } } } }); } else counts.already++;
        last = r._id;
      }
      if (write && batch.length) await c.audit_seals.bulkWrite(batch, { ordered: false });
    }
  };
  await values(false);
  await chain(false);
  if (apply) {
    Object.assign(counts, { values: 0, seals: 0, anchors: 0, already: 0 });
    await values(true);
    await chain(true);
    await audit(db, null, 'system.key_rotated', 'system', null, { values: counts.values, seals: counts.seals });
  }
  return counts;
}

if (import.meta.main) {
  try {
    const apply = process.argv.includes('--apply'), n = await rotate(process.env.APP_KEY_OLD ?? '', config.APP_KEY, apply);
    console.log(`${database.databaseName}: ${apply ? 'changed' : 'would change'} ${n.values} encrypted values, ${n.seals} audit seals and ${n.anchors} anchors. ${n.already} already use the new key.${apply ? '\nRemove APP_KEY_OLD, start the API servers with the new APP_KEY and take a new backup.' : '\nNothing was changed. Add "-- --apply" to change them.'}`);
  } catch (e: any) { console.error(e.message); process.exitCode = 1; }
  await client.close();
}
