// Approval decisions, delegation, workflow configuration.
import type { ApprovalItem } from '../../../shared/api.ts';
import { z } from 'zod';
import { ALL_TYPES, APPROVAL_TYPES, PASS_TYPES, PENDING_STATUSES, type PassType } from '../../../shared/domain.ts';
import { c, db, nextId, row, tx, type Tx } from '../database/db.ts';
import { Page } from '../middleware/page.ts';
import { can, pageQuery, route } from '../middleware/route.ts';
import type { User } from '../middleware/session.ts';
import { idName, usersWith } from '../services/access.ts';
import { audit } from '../services/audit.ts';
import { emit } from '../services/events.ts';
import { getSettings } from '../services/settings.ts';
import { conflict, forbidden, invalid, notFound } from '../utils/errors.ts';
import { localName } from '../utils/language.ts';
import { and, contains, join, mustExist } from '../utils/query.ts';
import { activateStep, eventInfo, holders, issueToken, lockPass, roundOf, setStatus } from './lifecycle.ts';

/** The user, and anyone who has delegated approvals to them now. */
const deciders = (u: User) => [u.id, ...u.delegatorIds];
/** Passes with a pending approval this user may decide: assigned directly or through a delegation in force now. */
export const assignedTo = (u: User) => ({ status: { $in: PENDING_STATUSES }, requesterId: { $ne: u.id }, ...(u.employeeId && { 'employee.employeeId': { $ne: u.employeeId } }),
  approvals: { $elemMatch: { status: 'PENDING', assignees: { $in: deciders(u) } } } });
export const canDecide = (u: User, p: any, a: any) => a.status === 'PENDING' && p.requesterId !== u.id && !(u.employeeId && p.employee?.employeeId === u.employeeId) && a.assignees.some((x: number) => deciders(u).includes(x));

/** When a step should be decided: the hours after which it goes to someone else, or else those of the reminder. Steps with neither have no time. */
export const respondBy = (a: { activatedAt: Date | null; escalateAfterHours?: number | null; remindAfterHours?: number | null }) => {
  const hours = a.escalateAfterHours ?? a.remindAfterHours;
  return a.activatedAt && hours ? new Date(a.activatedAt.getTime() + hours * 3600_000) : null;
};
/** The same in the database, and never later than the end of the requested time, when the request closes by itself. */
const dueAt = { $min: [{ $dateAdd: { startDate: '$a.activatedAt', unit: 'hour', amount: { $ifNull: ['$a.escalateAfterHours', '$a.remindAfterHours'] } } }, '$validUntil'] };

route('GET /approvals', {
  summary: 'Requests waiting for my decision, the most urgent first, or my past decisions',
  query: z.object({ ...pageQuery, view: z.enum(['pending', 'decided']).default('pending'), type: z.enum(ALL_TYPES).optional(), departmentId: z.coerce.number().int().optional(),
    show: z.enum(['late', 'escalated']).optional(), sort: z.enum(['due', 'starts', 'oldest']).default('due') }),
  handler: async ({ user, query: q }) => {
    const pending = q.view === 'pending', now = new Date(), words = q.q && contains(q.q);
    const base = [{ $match: pending ? assignedTo(user) : { 'approvals.decidedBy': user.id } }, { $set: { a: '$approvals' } }, { $unwind: '$a' },
      { $match: pending ? { 'a.status': 'PENDING', 'a.assignees': { $in: deciders(user) } } : { 'a.decidedBy': user.id } }, ...(pending ? [{ $set: { dueAt } }] : [])];
    const late = { dueAt: { $lt: now } }, escalated = { 'a.escalatedAt': { $type: 'date' } };
    const filter = { $match: and([q.type && { type: q.type }, q.departmentId && { departmentId: q.departmentId }, pending && q.show === 'late' && late, pending && q.show === 'escalated' && escalated,
      words && { $or: ['passNo', 'title', 'purpose', 'vehicleNo', 'employee.employeeNo'].map((k) => ({ [k]: words })) }]) };
    const order: Record<string, 1 | -1> = !pending ? { 'a.decidedAt': -1, 'a.id': -1 } : q.sort === 'due' ? { dueAt: 1, startsAt: 1, 'a.id': 1 } : q.sort === 'oldest' ? { 'a.activatedAt': 1, 'a.id': 1 } : { startsAt: 1, 'a.id': 1 };
    const [rows, [n], [all]] = await Promise.all([
      c.gate_passes.aggregate([...base, filter, { $sort: order }, { $skip: (q.page - 1) * q.pageSize }, { $limit: q.pageSize },
        ...join('users', 'requesterId', 'requesterName', 'displayName'), ...join('departments', 'departmentId', 'departmentName'), ...join('pass_reasons', 'reasonId', 'reasonName'),
        { $project: { _id: '$a.id', passId: '$_id', stepName: localName('a.name'), status: '$a.status', activatedAt: '$a.activatedAt', escalatedAt: '$a.escalatedAt', round: { $ifNull: ['$a.round', 1] }, dueAt: 1, decidedAt: '$a.decidedAt', comment: '$a.comment', passNo: 1, type: 1, passStatus: '$status',
          purpose: 1, startsAt: 1, returnDueAt: 1, title: 1, requesterName: 1, departmentName: 1, reasonName: 1 } }]).toArray(),
      c.gate_passes.aggregate([...base, filter, { $count: 'n' }]).toArray(),
      // The counts and choices describe everything waiting, whatever is filtered now.
      pending ? c.gate_passes.aggregate([...base, { $facet: { counts: [{ $group: { _id: null, all: { $sum: 1 }, late: { $sum: { $cond: [{ $and: [{ $ne: ['$dueAt', null] }, { $lt: ['$dueAt', now] }] }, 1, 0] } }, escalated: { $sum: { $cond: [{ $eq: [{ $type: '$a.escalatedAt' }, 'date'] }, 1, 0] } } } }, { $unset: '_id' }],
        types: [{ $group: { _id: '$type' } }, { $sort: { _id: 1 } }], departments: [{ $group: { _id: '$departmentId' } }, ...join('departments', '_id', 'name'), { $sort: { name: 1 } }] } }]).toArray() : []]);
    return new Page(rows.map((r) => row(r) as ApprovalItem), { page: q.page, pageSize: q.pageSize, total: n?.n ?? 0, at: now,
      ...(all && { counts: all.counts[0] ?? { all: 0, late: 0, escalated: 0 }, types: all.types.map((x: any) => x._id), departments: all.departments.map(row) }) });
  },
});

route('POST /approvals/:id/decision', {
  summary: 'Approve or reject an assigned request, or send it back to be corrected and submitted again',
  body: z.object({ decision: z.enum(['APPROVE', 'SEND_BACK', 'REJECT']), comment: z.string().trim().max(500).default('') })
    .refine((b) => b.decision !== 'REJECT' || b.comment, { path: ['comment'], message: 'Give a reason for the rejection' })
    .refine((b) => b.decision !== 'SEND_BACK' || b.comment, { path: ['comment'], message: 'Say what has to be corrected' }),
  handler: async ({ body, id, ...ctx }) => tx(async (t) => {
    const me = ctx.user.id, ref = await c.gate_passes.findOne({ 'approvals.id': id() }, { ...t.o, projection: { _id: 1 } });
    if (!ref) throw notFound('Approval');
    const pass = await lockPass(t, ref._id);
    if (holders(pass).includes(me)) throw forbidden('You cannot decide your own request.');
    const a = pass.approvals.find((x) => x.id === id())!, direct = a.assignees.includes(me), delegator = a.assignees.find((x) => ctx.user.delegatorIds.includes(x));
    if (!direct && !delegator) throw forbidden('This request is not assigned to you.');
    // An assigned visitor host may be any employee; every other step needs the approval permission.
    if (!can(ctx.user, 'approval.decide') && !(a.approverKind === 'HOST' && direct)) throw forbidden();
    if (a.status !== 'PENDING') throw conflict('This request has already been decided or closed.', 'ALREADY_DECIDED');
    if (getSettings()['approval.distinct_approvers'] && pass.approvals.some((x) => roundOf(x) === roundOf(a) && x.decidedBy === me))
      throw forbidden('You already approved an earlier level of this request. A different approver must decide this level.');

    const approve = body.decision === 'APPROVE', back = body.decision === 'SEND_BACK';
    if (approve && pass.validUntil! < new Date()) throw conflict('The requested time has passed, so this can no longer be approved.');
    Object.assign(a, { status: approve ? 'APPROVED' : back ? 'SENT_BACK' : 'REJECTED', decidedBy: me, onBehalfOf: direct ? null : delegator, decidedAt: new Date(), comment: body.comment || null });
    await audit(t, ctx, approve ? 'approval.approve' : back ? 'approval.send_back' : 'approval.reject', 'gate_pass', pass._id, { step: a.name, comment: body.comment, onBehalfOf: a.onBehalfOf });
    const next = pass.approvals.find((x) => x.status === 'WAITING');
    if (back) {
      // The requester corrects the same request: it keeps its number, documents and history, and every level decides again.
      pass.sentBack = { note: body.comment, by: me, at: a.decidedAt! };
      await setStatus(t, pass, 'DRAFT', ctx, body.comment);
      await emit(t, 'PASS_SENT_BACK', [pass.requesterId], eventInfo(pass, { note: body.comment }));
    } else if (!approve) {
      await setStatus(t, pass, 'REJECTED', ctx, body.comment);
      await emit(t, 'PASS_REJECTED', holders(pass), eventInfo(pass, { note: body.comment }));
    } else if (next) {
      await emit(t, 'PASS_STEP_APPROVED', holders(pass), eventInfo(pass, { step: a.name, stepSi: a.nameSi }));
      await activateStep(t, pass, next, ctx);
    } else {
      await setStatus(t, pass, 'APPROVED', ctx);
      issueToken(pass);
      await setStatus(t, pass, 'ISSUED', ctx);
      await emit(t, 'PASS_ISSUED', holders(pass), eventInfo(pass));
    }
    return { status: pass.status };
  }),
});

// --- Delegation --------------------------------------------------------------
route('GET /delegations', {
  summary: 'My approval delegations and possible delegates', perm: 'approval.decide',
  handler: async ({ user }) => {
    const [delegations, candidates] = await Promise.all([
      c.approval_delegations.aggregate([{ $match: { fromUserId: user.id, revokedAt: null, endsAt: { $gt: new Date() } } }, { $sort: { startsAt: 1 } }, ...join('users', 'toUserId', 'toName', 'displayName')]).toArray(),
      usersWith(db, 'approval.decide', { status: 'ACTIVE', _id: { $ne: user.id } })]);
    return { delegations: delegations.map(row), candidates: candidates.map(idName) };
  },
});
route('POST /delegations', {
  summary: 'Delegate my approvals to another approver for a period', perm: 'approval.decide',
  body: z.object({ toUserId: z.number().int(), startsAt: z.coerce.date(), endsAt: z.coerce.date(), reason: z.string().trim().max(200).default('') })
    .refine((b) => b.endsAt > b.startsAt && b.endsAt > new Date(), { path: ['endsAt'], message: 'End must be after the start and in the future' }),
  handler: async ({ body: b, ...ctx }) => tx(async (t) => {
    if (b.toUserId === ctx.user.id || !(await usersWith(t, 'approval.decide', { status: 'ACTIVE', _id: b.toUserId })).length) throw forbidden('That person is not allowed to approve requests.');
    const id = await nextId('approval_delegations');
    await t.add('approval_delegations', { _id: id, fromUserId: ctx.user.id, ...b, revokedAt: null, createdAt: new Date() });
    await audit(t, ctx, 'delegation.create', 'delegation', id, b);
    return { id };
  }),
});
route('DELETE /delegations/:id', {
  summary: 'End a delegation', perm: 'approval.decide',
  handler: async ({ id, ...ctx }) => tx(async (t) => {
    if (!(await c.approval_delegations.updateOne({ _id: id(), fromUserId: ctx.user.id, revokedAt: null }, { $set: { revokedAt: new Date() } }, t.o)).matchedCount) throw notFound('Delegation');
    await audit(t, ctx, 'delegation.revoke', 'delegation', id());
  }),
});

// --- Workflow configuration ----------------------------------------------------
route('GET /workflows', {
  summary: 'Active approval workflows with their steps', perm: 'workflow.manage',
  handler: async () => (await c.workflows.aggregate([{ $match: { isActive: true } }, ...join('departments', 'departmentId', 'departmentName'), { $sort: { passType: 1, departmentName: 1 } }]).toArray()).map(row),
});
route('GET /workflows/approvers', {
  summary: 'Users who may be named in a workflow step', perm: 'workflow.manage',
  handler: async () => (await usersWith(db, 'approval.decide')).map(idName),
});
route('GET /workflows/choices', {
  summary: 'Workflows that can be chosen for one employee', perm: ['employee.manage', 'workflow.manage'],
  handler: async () => (await c.workflows.aggregate([{ $match: { isActive: true, choiceId: { $ne: null } } }, { $sort: { name: 1, _id: 1 } }, { $project: { _id: '$choiceId', name: 1, steps: { $map: { input: '$steps', as: 's', in: localName('$s.name') } } } }]).toArray()).map(row),
});
/** An employee may only be given a workflow that exists now. */
export async function chosenWorkflow(t: Tx, choiceId: number | null | undefined) {
  if (!choiceId) return null;
  if (!(await c.workflows.findOne({ isActive: true, choiceId }, t.o))) throw invalid('Choose a workflow from the list.', [{ field: 'workflowId', message: 'Choose a workflow from the list.' }]);
  return choiceId;
}
const optId = z.number().int().positive().nullish();
const nameSi = z.string().trim().max(80).nullish().transform((v) => v || null);
const hours = z.number().int().min(1).max(720).nullish();
const workflowBody = z.object({
  name: z.string().trim().min(1).max(80), passType: z.enum(APPROVAL_TYPES as [PassType], { error: 'This type of record is never approved.' }), departmentId: optId,
  /** forEmployees makes a new workflow for chosen employees; choiceId names an existing one and stays the same in every version. */
  forEmployees: z.boolean().default(false), choiceId: optId,
  steps: z.array(z.object({ name: z.string().trim().min(1).max(80), nameSi, approverKind: z.enum(['EXECUTIVE', 'MANAGER', 'HOST', 'ROLE', 'USER']), roleId: optId, userId: optId,
    fallbackRoleId: optId, remindAfterHours: hours, escalateAfterHours: hours, escalationRoleId: optId })
    .refine((s) => s.approverKind !== 'ROLE' || s.roleId, { path: ['roleId'], message: 'Choose a role' })
    .refine((s) => s.approverKind !== 'USER' || s.userId, { path: ['userId'], message: 'Choose a user' })
    .refine((s) => !s.escalateAfterHours || s.escalationRoleId, { path: ['escalationRoleId'], message: 'Choose who to escalate to' })).min(1, 'Add at least one approval step').max(6),
}).refine((w) => w.passType === 'VISITOR' || w.steps.every((s) => s.approverKind !== 'HOST'), { path: ['steps'], message: 'Host approval is only for visitor passes' })
  .refine((w) => !(w.forEmployees || w.choiceId) || (w.passType === 'EMPLOYEE' && !w.departmentId), { path: ['passType'], message: 'A workflow for chosen employees is only for employee gate passes' });

route('POST /workflows', {
  summary: 'Save a workflow as a new version. Submitted requests keep the version they started with.', perm: 'workflow.manage', body: workflowBody,
  handler: async ({ body: b, ...ctx }) => tx(async (t) => {
    const departmentId = b.departmentId ?? null, all = (k: 'roleId' | 'userId' | 'fallbackRoleId' | 'escalationRoleId') => b.steps.map((s) => s[k]);
    await mustExist(t, { departments: [departmentId] });
    await mustExist(t, { users: all('userId'), roles: [...all('roleId'), ...all('fallbackRoleId'), ...all('escalationRoleId')] });
    const _id = await nextId('workflows'), choiceId = b.choiceId ?? (b.forEmployees ? _id : null);
    const old = await c.workflows.findOneAndUpdate({ isActive: true, passType: b.passType, departmentId, choiceId }, { $set: { isActive: false } }, t.o);
    if (b.choiceId && !old) throw notFound('Approval workflow');
    const steps = b.steps.map((s) => ({ name: s.name, nameSi: s.nameSi, approverKind: s.approverKind, roleId: s.approverKind === 'ROLE' ? s.roleId : null, userId: s.approverKind === 'USER' ? s.userId : null,
      fallbackRoleId: s.fallbackRoleId ?? null, remindAfterHours: s.remindAfterHours ?? null, escalateAfterHours: s.escalateAfterHours ?? null, escalationRoleId: s.escalationRoleId ?? null }));
    const w = { _id, name: b.name, passType: b.passType, departmentId, choiceId, version: (old?.version ?? 0) + 1, isActive: true, createdBy: ctx.user.id, createdAt: new Date(), steps };
    await c.workflows.insertOne(w, t.o);
    await audit(t, ctx, 'workflow.save', 'workflow', w._id, b, old && { id: old._id, version: old.version });
    return { id: w._id, version: w.version };
  }),
});
route('DELETE /workflows/:id', {
  summary: 'Remove a workflow of a department or of chosen employees; the default applies again', perm: 'workflow.manage',
  handler: async ({ id, ...ctx }) => tx(async (t) => {
    const old = await c.workflows.findOneAndUpdate({ _id: id(), isActive: true, $or: [{ departmentId: { $ne: null } }, { choiceId: { $ne: null } }] }, { $set: { isActive: false } }, t.o);
    if (!old) throw conflict('Default workflows cannot be removed, only edited.');
    const freed = old.choiceId ? (await c.employees.updateMany({ workflowId: old.choiceId }, { $set: { workflowId: null, updatedAt: new Date() } }, t.o)).modifiedCount : 0;
    await audit(t, ctx, 'workflow.remove', 'workflow', id(), old.choiceId ? { employees: freed } : null);
  }),
});

// --- Reasons -----------------------------------------------------------------
route('GET /reasons', { summary: 'Pass reasons', handler: async () => (await c.pass_reasons.find().sort({ passType: 1, _id: 1 }).toArray()).map(row) });
const reasonBody = z.object({ name: z.string().trim().min(1).max(80), nameSi, returnRequired: z.boolean(), attachmentRequired: z.boolean().default(false).transform(() => false), isActive: z.boolean() });
route('POST /reasons', {
  summary: 'Add a pass reason', perm: 'workflow.manage', body: reasonBody.extend({ passType: z.enum(PASS_TYPES) }),
  handler: async ({ body: b, ...ctx }) => tx(async (t) => {
    const id = await nextId('pass_reasons');
    await c.pass_reasons.insertOne({ _id: id, ...b }, t.o);
    await audit(t, ctx, 'reason.create', 'pass_reason', id, b);
    return { id };
  }),
});
route('PUT /reasons/:id', {
  summary: 'Update a pass reason', perm: 'workflow.manage', body: reasonBody,
  handler: async ({ body: b, id, ...ctx }) => tx(async (t) => {
    if (!(await c.pass_reasons.updateOne({ _id: id() }, { $set: b }, t.o)).matchedCount) throw notFound('Reason');
    await audit(t, ctx, 'reason.update', 'pass_reason', id(), b);
  }),
});
