import { c, lease, nextId, tx, type Tx } from '../database/db.ts';
import { auditHmac } from '../utils/crypto.ts';
import type { Actor } from '../middleware/route.ts';

/** Secrets, and visitor details that must be removable later. The audit log itself cannot be edited. */
const SECRET = /password|token|secret|hash|contact|visitorName|driverName|vehicleNo|idRef|phone|^person$/i;
const clean = (v: any): any => (v == null ? null : JSON.parse(JSON.stringify(v, (k, x) => (k && SECRET.test(k) ? '[redacted]' : x))));

/** Append an audit record. Pass the transaction so it commits with the change it describes. */
export async function audit(t: Tx, actor: Actor | null, action: string, entityType: string, entityId: unknown = null, after: unknown = null, before: unknown = null) {
  await t.add('audit_logs', { _id: await nextId('audit_logs', 50), actorId: actor?.user?.id ?? null, action, entityType, entityId: entityId == null ? null : String(entityId),
    before: clean(before), after: clean(after), requestId: actor?.requestId ?? null, ip: actor?.ip ?? null, createdAt: new Date() });
}

export const canonical = (l: any) => JSON.stringify([l._id, l.actorId, l.action, l.entityType, l.entityId, l.before, l.after, l.requestId, l.ip, l.createdAt]);

/** Records can commit slightly out of order, so recent ones are checked again. Older ones are never rescanned. */
export async function unsealed(max: number) {
  const last = await c.audit_seals.findOne({}, { sort: { _id: -1 } });
  const from = last && (await c.audit_logs.findOne({ _id: last.logId }))?.createdAt;
  return c.audit_logs.aggregate([{ $match: from ? { createdAt: { $gt: new Date(from.getTime() - 600_000) } } : {} }, { $sort: { createdAt: 1, _id: 1 } },
    { $lookup: { from: 'audit_seals', localField: '_id', foreignField: 'logId', as: 's' } }, { $match: { s: { $size: 0 } } }, { $unset: 's' }, { $limit: max }], { allowDiskUse: true }).toArray();
}

/** Extends the keyed hash chain over new audit records. Runs in the background so requests never wait on it. */
export const sealAudit = () => lease('audit-seal', 60, async () => {
  const rows = await unsealed(1000);
  if (rows.length) await tx(async (t) => {
    const seal = await c.audit_seals.findOne({}, { ...t.o, sort: { _id: -1 } }), anchor = await c.audit_anchors.findOne({}, { ...t.o, sort: { _id: -1 } });
    const last = (seal?._id ?? 0) > (anchor?._id ?? 0) ? seal : anchor;
    let seq = last?._id ?? 0, hash = last?.hash ?? '';
    for (const l of rows) await t.add('audit_seals', { _id: ++seq, logId: l._id, hash: (hash = auditHmac(hash + '|' + canonical(l))) });
  });
});

/** Recomputes the whole chain; reports the first record that no longer matches. */
/** Checks the chain and keeps the outcome, so System health can show when it was last checked and whether it held. */
export async function checkAudit() {
  const result = await verifyAudit();
  await c.system_status.updateOne({ _id: 'audit' }, { $set: { at: new Date(), ...result } }, { upsert: true });
  return result;
}
export async function verifyAudit() {
  const anchor = await c.audit_anchors.findOne({}, { sort: { _id: -1 } });
  if (anchor && anchor.signature !== auditHmac(`anchor|${anchor._id}|${anchor.hash}`)) return { ok: false, checked: 0, brokenAtLogId: null };
  let hash = anchor?.hash ?? '', after = anchor?._id ?? 0, checked = 0;
  for (;;) {
    const rows = await c.audit_seals.aggregate([{ $match: { _id: { $gt: after } } }, { $sort: { _id: 1 } }, { $limit: 2000 }, { $lookup: { from: 'audit_logs', localField: 'logId', foreignField: '_id', as: 'l' } }]).toArray();
    if (!rows.length) return { ok: true, checked };
    for (const r of rows) {
      hash = r.l[0] ? auditHmac(hash + '|' + canonical(r.l[0])) : '';
      if (r._id !== after + 1 || r.hash !== hash) return { ok: false, checked, brokenAtLogId: r.logId };
      after = r._id;
      checked++;
    }
  }
}
