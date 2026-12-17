// Approval decisions, delegation, workflow configuration.
import { z } from 'zod';
import { APPROVAL_TYPES, PASS_TYPES, PENDING_STATUSES, type PassType } from '../../../shared/domain.ts';
import { c, db, nextId, row, tx } from '../database/db.ts';
import { Page } from '../middleware/page.ts';
import { can, pageQuery, route } from '../middleware/route.ts';
import type { User } from '../middleware/session.ts';
import { idName, usersWith } from '../services/access.ts';
import { audit } from '../services/audit.ts';
import { emit } from '../services/events.ts';
import { getSettings } from '../services/settings.ts';
import { conflict, forbidden, notFound } from '../utils/errors.ts';
import { localName } from '../utils/language.ts';
import { join, mustExist } from '../utils/query.ts';
import { activateStep, eventInfo, holders, issueToken, lockPass, setStatus } from './lifecycle.ts';

/** The user, and anyone who has delegated approvals to them now. */
const deciders = (u: User) => [u.id, ...u.delegatorIds];
/** Passes with a pending approval this user may decide: assigned directly or through a delegation in force now. */
export const assignedTo = (u: User) => ({ status: { $in: PENDING_STATUSES }, requesterId: { $ne: u.id }, ...(u.employeeId && { 'employee.employeeId': { $ne: u.employeeId } }),
  approvals: { $elemMatch: { status: 'PENDING', assignees: { $in: deciders(u) } } } });
export const canDecide = (u: User, p: any, a: any) => a.status === 'PENDING' && p.requesterId !== u.id && !(u.employeeId && p.employee?.employeeId === u.employeeId) && a.assignees.some((x: number) => deciders(u).includes(x));

route('GET /approvals', {
  summary: 'Requests waiting for my decision, or my past decisions',
  query: z.object({ ...pageQuery, view: z.enum(['pending', 'decided']).default('pending') }),
  handler: async ({ user, query: q }) => {
    const pending = q.view === 'pending';
    const base = [{ $match: pending ? assignedTo(user) : { 'approvals.decidedBy': user.id } }, { $set: { a: '$approvals' } }, { $unwind: '$a' },
      { $match: pending ? { 'a.status': 'PENDING', 'a.assignees': { $in: deciders(user) } } : { 'a.decidedBy': user.id } }];
    const [rows, [n]] = await Promise.all([
      c.gate_passes.aggregate([...base, { $sort: pending ? { startsAt: 1, 'a.id': 1 } : { 'a.decidedAt': -1 } }, { $skip: (q.page - 1) * q.pageSize }, { $limit: q.pageSize },
        ...join('users', 'requesterId', 'requesterName', 'displayName'), ...join('departments', 'departmentId', 'departmentName'), ...join('pass_reasons', 'reasonId', 'reasonName'),
        { $project: { _id: '$a.id', passId: '$_id', stepName: localName('a.name'), status: '$a.status', activatedAt: '$a.activatedAt', decidedAt: '$a.decidedAt', comment: '$a.comment', passNo: 1, type: 1, passStatus: '$status',
          purpose: 1, startsAt: 1, returnDueAt: 1, title: 1, requesterName: 1, departmentName: 1, reasonName: 1 } }]).toArray(),
      c.gate_passes.aggregate([...base, { $count: 'n' }]).toArray()]);
    return new Page(rows.map(row), { page: q.page, pageSize: q.pageSize, total: n?.n ?? 0 });
  },
});

route('POST /approvals/:id/decision', {
  summary: 'Approve or reject an assigned request',
  body: z.object({ decision: z.enum(['APPROVE', 'REJECT']), comment: z.string().trim().max(500).default('') })
    .refine((b) => b.decision === 'APPROVE' || b.comment, { path: ['comment'], message: 'Give a reason for the rejection' }),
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
    if (getSettings()['approval.distinct_approvers'] && pass.approvals.some((x) => x.decidedBy === me))
      throw forbidden('You already approved an earlier level of this request. A different approver must decide this level.');

    const approve = body.decision === 'APPROVE';
    if (approve && pass.validUntil! < new Date()) throw conflict('The requested time has passed, so this can no longer be approved.');
    Object.assign(a, { status: approve ? 'APPROVED' : 'REJECTED', decidedBy: me, onBehalfOf: direct ? null : delegator, decidedAt: new Date(), comment: body.comment || null });
    await audit(t, ctx, approve ? 'approval.approve' : 'approval.reject', 'gate_pass', pass._id, { step: a.name, comment: body.comment, onBehalfOf: a.onBehalfOf });
    const next = pass.approvals.find((x) => x.status === 'WAITING');
    if (!approve) {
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
const optId = z.number().int().positive().nullish();
const nameSi = z.string().trim().max(80).nullish().transform((v) => v || null);
const hours = z.number().int().min(1).max(720).nullish();
const workflowBody = z.object({
  name: z.string().trim().min(1).max(80), passType: z.enum(APPROVAL_TYPES as [PassType], { error: 'This type of record is never approved.' }), departmentId: optId,
  steps: z.array(z.object({ name: z.string().trim().min(1).max(80), nameSi, approverKind: z.enum(['EXECUTIVE', 'MANAGER', 'HOST', 'ROLE', 'USER']), roleId: optId, userId: optId,
    fallbackRoleId: optId, remindAfterHours: hours, escalateAfterHours: hours, escalationRoleId: optId })
    .refine((s) => s.approverKind !== 'ROLE' || s.roleId, { path: ['roleId'], message: 'Choose a role' })
    .refine((s) => s.approverKind !== 'USER' || s.userId, { path: ['userId'], message: 'Choose a user' })
    .refine((s) => !s.escalateAfterHours || s.escalationRoleId, { path: ['escalationRoleId'], message: 'Choose who to escalate to' })).min(1, 'Add at least one approval step').max(6),
}).refine((w) => w.passType === 'VISITOR' || w.steps.every((s) => s.approverKind !== 'HOST'), { path: ['steps'], message: 'Host approval is only for visitor passes' });

route('POST /workflows', {
  summary: 'Save a workflow as a new version. Submitted requests keep the version they started with.', perm: 'workflow.manage', body: workflowBody,
  handler: async ({ body: b, ...ctx }) => tx(async (t) => {
    const departmentId = b.departmentId ?? null, all = (k: 'roleId' | 'userId' | 'fallbackRoleId' | 'escalationRoleId') => b.steps.map((s) => s[k]);
    await mustExist(t, { departments: [departmentId] });
    await mustExist(t, { users: all('userId'), roles: [...all('roleId'), ...all('fallbackRoleId'), ...all('escalationRoleId')] });
    const old = await c.workflows.findOneAndUpdate({ isActive: true, passType: b.passType, departmentId }, { $set: { isActive: false } }, t.o);
    const steps = b.steps.map((s) => ({ name: s.name, nameSi: s.nameSi, approverKind: s.approverKind, roleId: s.approverKind === 'ROLE' ? s.roleId : null, userId: s.approverKind === 'USER' ? s.userId : null,
      fallbackRoleId: s.fallbackRoleId ?? null, remindAfterHours: s.remindAfterHours ?? null, escalateAfterHours: s.escalateAfterHours ?? null, escalationRoleId: s.escalationRoleId ?? null }));
    const w = { _id: await nextId('workflows'), name: b.name, passType: b.passType, departmentId, version: (old?.version ?? 0) + 1, isActive: true, createdBy: ctx.user.id, createdAt: new Date(), steps };
    await c.workflows.insertOne(w, t.o);
    await audit(t, ctx, 'workflow.save', 'workflow', w._id, b, old && { id: old._id, version: old.version });
    return { id: w._id, version: w.version };
  }),
});
route('DELETE /workflows/:id', {
  summary: 'Remove a department-specific workflow; the default applies again', perm: 'workflow.manage',
  handler: async ({ id, ...ctx }) => tx(async (t) => {
    if (!(await c.workflows.updateOne({ _id: id(), isActive: true, departmentId: { $ne: null } }, { $set: { isActive: false } }, t.o)).matchedCount) throw conflict('Default workflows cannot be removed, only edited.');
    await audit(t, ctx, 'workflow.remove', 'workflow', id());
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
