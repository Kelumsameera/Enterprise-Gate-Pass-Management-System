// Data retention. The API only edits policies and counts what they would remove.
// Removal is a separate command (src/jobs/retention.ts) that connects as the database owner.
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { BSON, type ObjectId } from 'mongodb';
import { ALL_TYPES, words } from '../../../shared/domain.ts';
import { c, db, row, tx, type Name, type Tx } from '../database/db.ts';
import { files } from './files.ts';
import { auditHmac } from '../utils/crypto.ts';
import { join as joinName } from '../utils/query.ts';
import { audit } from './audit.ts';

/** Passes that must be kept, whatever the policy says. "all" = a hold covers everything. */
interface Kept { all: boolean; any: boolean; passes: number[] }
async function kept(t: Tx): Promise<Kept> {
  const holds = await c.legal_holds.find({ releasedAt: null }, t.o).toArray(), incidents = await c.security_incidents.distinct('passId', { passId: { $ne: null } }, t.o);
  return { all: holds.some((h) => !h.passId), any: holds.length > 0, passes: [...holds.flatMap((h) => h.passId ?? []), ...incidents] };
}
/** Finished passes past their date. Passes on legal hold or linked to a security incident are always kept. */
const finished = (before: Date, k: Kept) => ({ status: { $in: ['COMPLETED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'REVOKED'] }, updatedAt: { $lt: before }, _id: { $nin: k.passes } });
/** Keeps only records whose pass is finished. */
const ofFinishedPass = (before: Date, k: Kept) => [{ $lookup: { from: 'gate_passes', localField: 'passId', foreignField: '_id', as: 'p', pipeline: [{ $match: finished(before, k) }, { $project: { _id: 1 } }] } }, { $match: { p: { $ne: [] } } }];

interface Category {
  label: string; from: Name;
  /** Selects the records to remove. */
  find: (before: Date, k: Kept) => object[];
  /** Other records removed together with them: collection and the field that points to them. */
  with?: [name: Name, field: string][];
  scrub?: object;
}
const movements = (type: string): Category => ({
  label: `${words(type)} entry and exit records`, from: 'gate_movements', find: (b, k) => [{ $match: { type } }, ...ofFinishedPass(b, k)], with: [['gate_verifications', 'movementId']],
});
export const CATEGORIES: Record<string, Category> = {
  visitor_details: {
    label: 'Visitor names, companies and contacts', from: 'gate_passes', find: (b, k) => [{ $match: { ...finished(b, k), type: 'VISITOR', title: { $ne: 'Removed' } } }],
    scrub: { title: 'Removed', 'visitor.visitorName': 'Removed', 'visitor.company': '', 'visitor.contactEnc': null, 'visitor.vehicleNo': null, 'visitor.badgeNo': null, details: {}, vehicleNo: null, vehicleKey: null },
  },
  attachments: { label: 'Documents attached to passes', from: 'attachments', find: (b, k) => [{ $match: { passId: { $ne: null } } }, ...ofFinishedPass(b, k)] },
  ...Object.fromEntries(ALL_TYPES.map((t) => [`movements_${t.toLowerCase()}`, movements(t)])),
  passes: {
    label: 'Finished gate passes (after their entry and exit records are removed)', from: 'gate_passes',
    find: (b, k) => [{ $match: finished(b, k) }, { $lookup: { from: 'gate_movements', localField: '_id', foreignField: 'passId', as: 'm', pipeline: [{ $limit: 1 }] } }, { $match: { m: [] } }],
    with: [['attachments', 'passId'], ['legal_holds', 'passId'], ['gate_verifications', 'passId']],
  },
  notifications: { label: 'Notifications', from: 'app_events', find: (b) => [{ $match: { processedAt: { $lt: b } } }], with: [['notifications', 'eventId']] },
  sessions: { label: 'Ended sign-in sessions', from: 'sessions', find: (b) => [{ $match: { $or: [{ revokedAt: { $lt: b } }, { revokedAt: null, expiresAt: { $lt: b } }] } }] },
  audit_logs: { label: 'Audit log', from: 'audit_logs', find: () => [], with: [['audit_seals', 'logId']] },
};

async function find(t: Tx, category: string, keepDays: number, limit?: number): Promise<{ n: number; ids: number[] }> {
  const x = CATEGORIES[category], before = new Date(Date.now() - keepDays * 86_400_000), k = await kept(t);
  let from = x.from, stages = x.find(before, k), id = '$_id';
  if (k.all) return { n: 0, ids: [] };
  if (category === 'audit_logs') {
    // The hash chain can only be shortened from its start, so any active hold keeps the whole log.
    if (k.any) return { n: 0, ids: [] };
    // Records are sealed in time order to within ten minutes, so the first newer seal is among these.
    const [first] = await c.audit_logs.aggregate([{ $match: { createdAt: { $gte: before } } }, { $sort: { createdAt: 1 } }, { $limit: 20_000 }, { $lookup: { from: 'audit_seals', localField: '_id', foreignField: 'logId', as: 's' } }, { $unwind: '$s' }, { $group: { _id: null, seq: { $min: '$s._id' } } }], t.o).toArray();
    from = 'audit_seals'; stages = [{ $match: { _id: { $lt: first?.seq ?? 0 } } }]; id = '$logId';
  }
  if (!limit) return { n: (await c[from].aggregate([...stages, { $count: 'n' }], t.o).toArray())[0]?.n ?? 0, ids: [] };
  const ids = (await c[from].aggregate([...stages, { $sort: { _id: 1 } }, { $limit: limit }, { $project: { id } }], t.o).toArray()).map((r) => r.id);
  return { n: ids.length, ids };
}

export async function retentionReport() {
  const policies = await c.retention_policies.aggregate([{ $sort: { position: 1 } }, ...joinName('users', 'updatedBy', 'updatedByName', 'displayName')]).toArray();
  return Promise.all(policies.map(async (p) => { const { id: category, ...rest } = row(p); return { category, ...rest, label: CATEGORIES[category].label, due: p.keepDays ? (await find(db, category, p.keepDays)).n : null }; }));
}

/** Writes the records in MongoDB's extended JSON, which mongoimport can read back. */
async function archive(folder: string, name: string, batch: number, docs: object[]) {
  if (docs.length) await pipeline([docs.map((d) => BSON.EJSON.stringify(d, { relaxed: false })).join('\n') + '\n'], createGzip(), createWriteStream(join(folder, `${name}-${batch}.jsonl.gz`), { mode: 0o600, flush: true }));
}

/** Removes what one approved policy allows. Each batch is archived to disk before its transaction commits. */
export async function runPolicy(category: string, archiveRoot: string, batchSize = 1000) {
  const x = CATEGORIES[category], folder = join(archiveRoot, category);
  let removed = 0;
  for (let batch = 1; ; batch++) {
    let gone: ObjectId[] = [];
    const n = await tx(async (t) => {
      gone = [];
      // Writing the policy here makes a new legal hold or a switched-off policy conflict with this batch, so it takes effect at once.
      const p = await c.retention_policies.findOneAndUpdate({ _id: category as any, enabled: true }, { $set: { lastRunAt: new Date() } }, t.o);
      if (!p) return 0;
      const { ids } = await find(t, category, p.keepDays, batchSize);
      if (!ids.length) return 0;
      if (x.scrub) { await c[x.from].updateMany({ _id: { $in: ids } }, { $set: x.scrub }, t.o); return ids.length; }
      if (p.archive) await mkdir(folder, { recursive: true });
      if (category === 'audit_logs') {
        const last = (await c.audit_seals.findOne({ logId: { $in: ids } }, { ...t.o, sort: { _id: -1 } }))!;
        await t.add('audit_anchors', { _id: last._id, hash: last.hash, signature: auditHmac(`anchor|${last._id}|${last.hash}`) });
      }
      for (const [name, field] of [...(x.with ?? []), [x.from, '_id'] as [Name, string]]) {
        const where = { [field]: { $in: ids } }, docs = p.archive || name === 'attachments' ? await c[name].find(where, t.o).toArray() : [];
        if (p.archive) await archive(folder, name, batch, docs);
        if (name === 'attachments') for (const { fileId } of docs) {
          if (p.archive) await pipeline(files.openDownloadStream(fileId), createWriteStream(join(folder, String(fileId)), { mode: 0o600, flush: true }));
          gone.push(fileId);
        }
        await c[name].deleteMany(where, t.o);
      }
      return ids.length;
    });
    for (const f of gone) await files.delete(f).catch(() => {});
    removed += n;
    if (n < batchSize) break;
  }
  if (removed) await audit(db, null, 'retention.run', 'retention_policy', category, { removed });
  return removed;
}
