// Answers people keep for themselves: the request they are filling in, request templates and report filters.
// Everything is encrypted as one block, because a request can hold contact numbers. Nobody but the owner can read it.
import type { SavedItem } from '../../../shared/api.ts';
import { z } from 'zod';
import { APPROVAL_TYPES, type PassType } from '../../../shared/domain.ts';
import { FIELDS } from '../../../shared/fields.ts';
import { c, nextId, type Tx } from '../database/db.ts';
import { can, route } from '../middleware/route.ts';
import type { User } from '../middleware/session.ts';
import { decrypt, encrypt } from '../utils/crypto.ts';
import { conflict, forbidden, invalid, notFound } from '../utils/errors.ts';

const DAYS = 30, MOST = 20;
const PASS_KEYS = ['reasonId', 'purpose', 'gateId', 'startsAt', 'returnDueAt', 'linkedPassNo', 'employeeId', 'responsibleEmployeeId', 'hostEmployeeId', 'visitorName', 'company', 'contact', 'vehicleNo', 'items'];
const REPORT_KEYS = ['period', 'from', 'to', 'type', 'departmentId', 'gateId', 'ownership', 'vehicle', 'status', 'sort', 'dir'];
const answers = z.record(z.string().max(60), z.any()).refine((v) => JSON.stringify(v).length <= 60_000, 'Too long or too large');
/** Only the questions that exist, so the store cannot be used for anything else. */
const only = (data: Record<string, any>, keys: string[]) => encrypt(JSON.stringify(Object.fromEntries(Object.entries(data).filter(([k]) => keys.includes(k)))));
const keysOf = (type: PassType) => [...PASS_KEYS, ...FIELDS[type].map((f) => f.key)];
const mayCreate = (u: User, type: string) => { if (!can(u, 'pass.create.' + type.toLowerCase())) throw forbidden(); };
const creating = APPROVAL_TYPES.map((t) => 'pass.create.' + t.toLowerCase());
const passType = z.enum(APPROVAL_TYPES);

/** The unfinished copy is not needed any more once its answers are in a gate pass. */
export const forgetUnfinished = (t: Tx, userId: number, type: string, passId: number) => c.saved_items.deleteOne({ userId, kind: 'DRAFT', type, passId }, t.o);

route('GET /saved', {
  summary: 'My unfinished request, request templates or saved report filters', query: z.object({ kind: z.enum(['DRAFT', 'TEMPLATE', 'REPORT']), type: z.string().max(40).optional(), passId: z.coerce.number().int().min(0).optional() }),
  handler: async ({ user, query: q }): Promise<SavedItem[]> => {
    const rows = await c.saved_items.find({ userId: user.id, kind: q.kind, ...(q.type && { type: q.type }), ...(q.kind === 'DRAFT' && { passId: q.passId ?? 0 }) }).sort({ name: 1, _id: 1 }).toArray();
    return rows.flatMap((r) => {
      try { return [{ id: r._id, type: r.type, name: r.name, version: r.version, updatedAt: r.updatedAt, data: JSON.parse(decrypt(r.dataEnc)) }]; } catch { return []; } // written with an earlier key
    });
  },
});
route('PUT /saved/unfinished', {
  summary: 'Keep the request I am filling in. version is the one from the last answer, 0 at first; an older one is refused.', perm: creating,
  body: z.object({ type: passType, passId: z.number().int().min(0).default(0), version: z.number().int().min(0), data: answers }),
  handler: async ({ user, body: b }) => {
    mayCreate(user, b.type);
    if (b.passId && !(await c.gate_passes.findOne({ _id: b.passId, requesterId: user.id, type: b.type, status: 'DRAFT' }, { projection: { _id: 1 } }))) throw notFound('Gate pass');
    const key = { userId: user.id, kind: 'DRAFT', type: b.type, passId: b.passId }, now = new Date();
    const set = { dataEnc: only(b.data, keysOf(b.type)), version: b.version + 1, updatedAt: now, expiresAt: new Date(now.getTime() + DAYS * 86_400_000) };
    const other = () => conflict('This request was changed in another window. Reload the page to see the latest answers.');
    if (b.version) { if (!(await c.saved_items.updateOne({ ...key, version: b.version }, { $set: set })).matchedCount) throw other(); }
    else await c.saved_items.insertOne({ _id: await nextId('saved_items'), ...key, name: '', ...set }).catch((e) => { throw e.code === 11000 ? other() : e; });
    return { version: set.version, updatedAt: now };
  },
});
route('POST /saved', {
  summary: 'Save a request template or report filters under a name', perm: [...creating, 'report.view'],
  body: z.object({ kind: z.enum(['TEMPLATE', 'REPORT']), type: z.string().regex(/^[\w-]{1,40}$/), name: z.string().trim().min(1).max(60), data: answers }),
  handler: async ({ user, body: b }) => {
    const type = b.kind === 'TEMPLATE' ? passType.safeParse(b.type).data : b.type;
    if (!type) throw invalid('Some fields need attention.', [{ field: 'type', message: 'Check this value' }]);
    if (b.kind === 'TEMPLATE') mayCreate(user, type); else if (!can(user, 'report.view')) throw forbidden();
    if ((await c.saved_items.countDocuments({ userId: user.id, kind: b.kind })) >= MOST) throw invalid('You can keep at most {max}. Delete one first.', undefined, { max: MOST });
    const _id = await nextId('saved_items');
    await c.saved_items.insertOne({ _id, userId: user.id, kind: b.kind, type, passId: 0, name: b.name, version: 1, updatedAt: new Date(), dataEnc: only(b.data, b.kind === 'TEMPLATE' ? keysOf(type as PassType) : REPORT_KEYS) })
      .catch((e) => { throw e.code === 11000 ? invalid('You already use this name.', [{ field: 'name', message: 'You already use this name.' }]) : e; });
    return { id: _id };
  },
});
route('DELETE /saved/:id', {
  summary: 'Delete something I saved',
  handler: async ({ user, id }) => { if (!(await c.saved_items.deleteOne({ _id: id(), userId: user.id })).deletedCount) throw notFound('Record'); },
});
