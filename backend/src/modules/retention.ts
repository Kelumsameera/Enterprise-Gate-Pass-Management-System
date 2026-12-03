import { z } from 'zod';
import { c, nextId, row, tx } from '../database/db.ts';
import { route } from '../middleware/route.ts';
import { audit } from '../services/audit.ts';
import { retentionReport } from '../services/retention.ts';
import { conflict, notFound } from '../utils/errors.ts';
import { join } from '../utils/query.ts';

const perm = 'retention.manage';
route('GET /retention', { summary: 'Retention policies, with how many records each would remove now', perm, handler: retentionReport });
route('PUT /retention/:category', {
  summary: 'Change a retention policy. Turning it on needs a reference to the approval.', perm,
  body: z.object({ keepDays: z.number().int().min(30, 'Keep records for at least 30 days').max(36_500).nullable(), archive: z.boolean(), enabled: z.boolean(), approvalRef: z.string().trim().max(300).default('') })
    .refine((b) => !b.enabled || b.keepDays, { path: ['keepDays'], message: 'Enter how long to keep records' })
    .refine((b) => !b.enabled || b.approvalRef.length >= 5, { path: ['approvalRef'], message: 'Enter who approved this and where it is recorded' }),
  handler: ({ body: b, req, ...ctx }) => tx(async (t) => {
    const before = await c.retention_policies.findOneAndUpdate({ _id: String(req.params.category) as any }, { $set: { ...b, approvalRef: b.approvalRef || null, updatedBy: ctx.user.id, updatedAt: new Date() } }, t.o);
    if (!before) throw notFound('Policy');
    await audit(t, ctx, 'retention.policy', 'retention_policy', req.params.category, b, before);
  }),
});
route('GET /legal-holds', {
  summary: 'Active legal holds', perm,
  handler: async () => (await c.legal_holds.aggregate([{ $match: { releasedAt: null } }, { $sort: { _id: -1 } }, ...join('gate_passes', 'passId', 'passNo', 'passNo'), ...join('users', 'createdBy', 'createdByName', 'displayName')]).toArray()).map(row),
});
route('POST /legal-holds', {
  summary: 'Protect one pass, or everything, from removal', perm, body: z.object({ passNo: z.string().trim().max(30).default(''), reason: z.string().trim().min(5, 'Give the reason').max(500) }),
  handler: ({ body: b, ...ctx }) => tx(async (t) => {
    const p = b.passNo ? await c.gate_passes.findOne({ passNo: b.passNo.toUpperCase() }, t.o) : null;
    if (b.passNo && !p) throw notFound('Gate pass');
    // A removal that is running now touches its policy too, so it conflicts and starts again with this hold in place.
    await c.retention_policies.updateMany({}, { $set: { holdsChangedAt: new Date() } }, t.o);
    const id = await nextId('legal_holds');
    await t.add('legal_holds', { _id: id, passId: p?._id ?? null, reason: b.reason, createdBy: ctx.user.id, createdAt: new Date(), releasedBy: null, releasedAt: null });
    await audit(t, ctx, 'legal_hold.create', 'legal_hold', id, b);
    return { id };
  }),
});
route('POST /legal-holds/:id/release', {
  summary: 'Release a legal hold', perm,
  handler: ({ id, ...ctx }) => tx(async (t) => {
    if (!(await c.legal_holds.updateOne({ _id: id(), releasedAt: null }, { $set: { releasedAt: new Date(), releasedBy: ctx.user.id } }, t.o)).matchedCount) throw conflict('This hold is not active.');
    await audit(t, ctx, 'legal_hold.release', 'legal_hold', id());
  }),
});
