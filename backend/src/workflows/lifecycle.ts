// Pass state machine, QR token issue and submission.
import { PENDING_STATUSES, TRANSITIONS, workflowMode, type PassStatus, type PassType } from '../../../shared/domain.ts';
import { c, nextId, tx, type Tx } from '../database/db.ts';
import type { Actor } from '../middleware/route.ts';
import { usersWith } from '../services/access.ts';
import { audit } from '../services/audit.ts';
import { emit, live } from '../services/events.ts';
import { checkLimit } from '../services/limits.ts';
import { getSettings } from '../services/settings.ts';
import { encrypt, randomToken, sha256 } from '../utils/crypto.ts';
import { conflict, invalid, notFound } from '../utils/errors.ts';

export interface Approval {
  id: number; workflowId: number; stepNo: number; name: string; nameSi: string | null; approverKind: string; status: 'WAITING' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'SENT_BACK' | 'VOID'; assignees: number[];
  activatedAt: Date | null; decidedBy: number | null; onBehalfOf: number | null; decidedAt: Date | null; comment: string | null;
  /** Counts submissions: 1, then one more after every correction. Older records have none and count as 1. */
  round?: number;
  remindAfterHours: number | null; escalateAfterHours: number | null; escalationRoleId: number | null; remindedAt: Date | null; escalatedAt: Date | null;
}
export interface Item { id: number; lineNo: number; code: string; description: string; serialNo: string | null; condition: string | null; quantity: number; uom: string; returnedQty: number; [other: string]: any }
export interface Meter { unit: 'km'; start: number; startAt: Date; startBy: number; startPhotoId: number | null; end: number | null; endAt: Date | null; endBy: number | null; endPhotoId: number | null; distance: number | null;
  reset: { before: number; after: number; reason: string; by: number; at: Date } | null; corrections: any[] }
export interface Pass {
  _id: number; passNo: string; type: PassType; status: PassStatus; title: string; requesterId: number; departmentId: number; gateId: number | null;
  firstDirection: 'IN' | 'OUT'; returnRequired: boolean; startsAt: Date; returnDueAt: Date | null; validFrom: Date | null; validUntil: Date | null; reasonId: number;
  employee?: any; visitor?: any; details: Record<string, any>;
  vehicleNo?: string | null; vehicleKey?: string | null; responsibleEmployeeId?: number | null; recordedEmployeeId?: number | null; linkedPassId?: number | null;
  /** Vehicle journeys: odometer readings and the distance calculated from them. */
  meter?: Meter;
  /** Guardroom records: who is informed. */
  recipients?: number[]; acknowledged?: { userId: number; at: Date }[];
  /** Why an approver sent the request back. Cleared when it is submitted again. */
  sentBack?: { note: string; by: number; at: Date } | null;
  items: Item[]; approvals: Approval[]; history: any[]; qr: { hash: string; enc: string; createdAt: Date; revokedAt: Date | null }[];
  movementCount: number; lastMovementAt: Date | null; firstMovementAt: Date | null; firstGateId: number | null;
  [other: string]: any;
  // Looked up when the pass is loaded, never stored.
  readonly requesterName: string; readonly requesterEmployeeId: number | null;
  /** The subject's own login, when they have one: they may not approve either. */
  readonly subjectUserId: number | null;
}

/** Loads a pass for changing. It is saved when the transaction ends; if someone else changed it meanwhile, the transaction runs again from here. */
export async function lockPass(t: Tx, id: number): Promise<Pass> {
  const [found] = await c.gate_passes.aggregate([{ $match: { _id: id } },
    { $lookup: { from: 'users', localField: 'requesterId', foreignField: '_id', as: 'r', pipeline: [{ $project: { displayName: 1, employeeId: 1 } }] } },
    { $lookup: { from: 'users', localField: 'employee.employeeId', foreignField: 'employeeId', as: 's', pipeline: [{ $match: { employeeId: { $type: 'number' } } }, { $project: { _id: 1 } }] } }], t.o).toArray();
  if (!found) throw notFound('Gate pass');
  const { r: [r], s: [s], ...p } = found;
  const looked = { requesterName: r?.displayName ?? '', requesterEmployeeId: r?.employeeId ?? null, subjectUserId: s?._id ?? null };
  for (const [k, value] of Object.entries(looked)) Object.defineProperty(p, k, { value, enumerable: false });
  p.updatedAt = new Date();
  t.save('gate_passes', p);
  return p as any;
}

const CLOSED: PassStatus[] = ['COMPLETED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'REVOKED'];

export async function setStatus(t: Tx, pass: Pass, to: PassStatus, actor: Actor | null, note: string | null = null) {
  if (!TRANSITIONS[pass.status].includes(to)) throw conflict('This is not possible for a pass in its current state.', 'INVALID_TRANSITION');
  const now = new Date(), from = pass.status;
  pass.history.push({ from, to, at: now, actorId: actor?.user?.id ?? null, note });
  pass.status = to;
  if (note && to !== 'DRAFT') pass.closedReason = note;
  if (to === 'ISSUED') pass.issuedAt = now;
  if (to === 'COMPLETED') pass.completedAt = now;
  if (CLOSED.includes(to)) revokeTokens(pass);
  if (CLOSED.includes(to) || to === 'DRAFT') {
    for (const a of pass.approvals) if (a.status === 'WAITING' || a.status === 'PENDING') a.status = 'VOID';
  }
  await audit(t, actor, 'pass.' + to.toLowerCase(), 'gate_pass', pass._id, { status: to, note }, { status: from });
  await live(t, { topic: 'passes', users: [...new Set([...holders(pass), ...(pass.recipients ?? []), ...pass.approvals.flatMap((a) => a.assignees)])], departmentId: pass.departmentId, gateId: pass.gateId });
}

export const holders = (p: Pick<Pass, 'requesterId' | 'subjectUserId'>) => [p.requesterId, ...(p.subjectUserId ? [p.subjectUserId] : [])];
export const eventInfo = (p: Pass, extra: object = {}) => ({ passId: p._id, passNo: p.passNo, type: p.type, requester: p.requesterName, ...extra });

const revokeTokens = (p: Pass) => { for (const k of p.qr) k.revokedAt ??= new Date(); };
/** Issues a fresh random QR token; any earlier token for the pass stops working. */
export function issueToken(p: Pass) {
  const token = randomToken();
  revokeTokens(p);
  p.qr.push({ hash: sha256(token), enc: encrypt(token), createdAt: new Date(), revokedAt: null });
}

export const requiresModule = (type: PassType) => {
  if (!getSettings()[`modules.${type.toLowerCase() as 'visitor'}`]) throw invalid('This type of gate pass is turned off.');
};

/** What decides the route of a request. A preview has only this; a saved pass has more. */
export type Asked = Pick<Pass, 'type' | 'departmentId' | 'requesterId' | 'requesterEmployeeId' | 'subjectUserId' | 'employee' | 'visitor'>;

/** Finds who decides each step. A person is never asked to approve their own request. */
async function approverFinder(t: Tx, pass: Asked) {
  const approvers = await usersWith(t, 'approval.decide');
  const departments = new Map((await c.departments.find({}, { ...t.o, projection: { parentId: 1, supervisors: 1 } }).toArray()).map((d) => [d._id, d]));
  const host: number | null = pass.visitor?.hostEmployeeId ?? null, employeeId = pass.employee?.employeeId ?? host ?? pass.requesterEmployeeId;
  const employee = employeeId && (await c.employees.findOne({ _id: employeeId }, t.o));
  const hostUser = host && (await c.users.findOne({ employeeId: host, status: 'ACTIVE' }, { ...t.o, projection: { _id: 1 } }));

  return (step: any, excluded: number[]): number[] => {
    const free = approvers.filter((u) => !excluded.includes(u._id)), inRole = (role: number) => free.filter((u) => u.roleIds.includes(role)).map((u) => u._id);
    /** Nearest supervisor with a usable account: the employee's own override first, then the department chain upwards. */
    const supervisor = (level: string) => {
      const ids = [employee?.supervisors?.[level]], seen = new Set<number>();
      for (let d = departments.get(pass.departmentId); d && !seen.has(d._id); d = departments.get(d.parentId)) { seen.add(d._id); ids.push(d.supervisors[level]); }
      for (const id of ids) { const u = id && free.find((x) => x.employeeId === id); if (u) return [u._id]; }
      return [];
    };
    let found: number[] = [];
    if (step.approverKind === 'ROLE') found = inRole(step.roleId);
    else if (step.approverKind === 'USER') found = free.filter((u) => u._id === step.userId).map((u) => u._id);
    else if (step.approverKind !== 'HOST') found = supervisor(step.approverKind);
    else {
      if (hostUser && !excluded.includes(hostUser._id)) found = [hostUser._id];
      // A host registering their own visitor cannot approve it: their executive, then manager, decides.
      for (const level of ['EXECUTIVE', 'MANAGER']) if (!found.length) found = supervisor(level);
    }
    return found.length || !step.fallbackRoleId ? found : inRole(step.fallbackRoleId);
  };
}

/** Which submission of the request a decision belongs to. */
export const roundOf = (a?: { round?: number }) => a?.round ?? 1;

/** Puts a workflow step in front of its approvers. */
export async function activateStep(t: Tx, pass: Pass, approval: Approval, actor: Actor) {
  approval.status = 'PENDING';
  approval.activatedAt = new Date();
  await emit(t, 'APPROVAL_REQUIRED', approval.assignees, eventInfo(pass));
  await setStatus(t, pass, approval.approverKind === 'EXECUTIVE' ? 'PENDING_EXECUTIVE' : approval.approverKind === 'MANAGER' ? 'PENDING_MANAGER' : 'PENDING_APPROVAL', actor);
}

/** The steps of a request and who would decide each. A step without anyone has no assignees. Submitting uses the same plan, so a preview cannot differ from it. */
export async function planRoute(t: Tx, pass: Asked) {
  // A workflow chosen for this employee comes first, then the department's, then the default. One that was removed no longer counts.
  const own = pass.type === 'EMPLOYEE' && pass.employee ? (await c.employees.findOne({ _id: pass.employee.employeeId }, { ...t.o, projection: { workflowId: 1 } }))?.workflowId : null;
  const flows = await c.workflows.find({ isActive: true, passType: pass.type, $or: [{ choiceId: null, departmentId: { $in: [pass.departmentId, null] } }, ...(own ? [{ choiceId: own }] : [])] }, t.o).toArray();
  const flow = flows.find((f) => f.choiceId) ?? flows.find((f) => f.departmentId) ?? flows[0];
  if (!flow?.steps.length) throw invalid('No approval workflow is configured for this pass type.');
  const find = await approverFinder(t, pass), excluded = holders(pass), distinct = getSettings()['approval.distinct_approvers'];
  const steps = flow.steps.map((step: any) => {
    const assignees = find(step, excluded);
    if (distinct && assignees.length === 1) excluded.push(assignees[0]);
    return { step, assignees };
  });
  return { workflowId: flow._id as number, steps: steps as { step: any; assignees: number[] }[] };
}

export async function submitPass(t: Tx, pass: Pass, actor: Actor) {
  if (pass.status !== 'DRAFT') throw conflict('This request was already submitted.');
  requiresModule(pass.type);
  if (workflowMode(pass.type) === 'NOTIFICATION_ONLY') throw conflict('This type of record is not submitted for approval.');
  // Supporting documents are always optional: a request is never held back for want of one.
  const s = getSettings();
  const validUntil = new Date(pass.startsAt.getTime() + s[`pass.late_minutes.${pass.type.toLowerCase() as 'employee'}`] * 60_000);
  if (validUntil < new Date()) throw invalid('The requested time has passed. Edit the request and choose a later time.');
  Object.assign(pass, { submittedAt: new Date(), validFrom: new Date(pass.startsAt.getTime() - s['pass.early_minutes'] * 60_000), validUntil });

  if (pass.type === 'EMPLOYEE') await checkLimit(t, pass.employee!.employeeId, pass.departmentId, pass.startsAt);

  const plan = await planRoute(t, pass), earlier = pass.approvals.length, round = roundOf(pass.approvals.at(-1)) + (earlier ? 1 : 0);
  for (const [i, { step, assignees }] of plan.steps.entries()) {
    if (!assignees.length) throw invalid('No approver is available for "{step}". Ask an administrator to check the department approvers.', undefined, { step: step.name });
    pass.approvals.push({ id: await nextId('pass_approvals', 20), workflowId: plan.workflowId, round, stepNo: i + 1, name: step.name, nameSi: step.nameSi ?? null, approverKind: step.approverKind, status: 'WAITING', assignees,
      activatedAt: null, decidedBy: null, onBehalfOf: null, decidedAt: null, comment: null,
      remindAfterHours: step.remindAfterHours, escalateAfterHours: step.escalateAfterHours, escalationRoleId: step.escalationRoleId, remindedAt: null, escalatedAt: null });
  }
  await emit(t, 'PASS_SUBMITTED', holders(pass), eventInfo(pass));
  pass.sentBack = null;
  await activateStep(t, pass, pass.approvals[earlier], actor);
}

/** Closes requests and passes whose first-movement window has ended. */
export async function expirePasses() {
  const due = () => ({ status: { $in: [...PENDING_STATUSES, 'ISSUED', 'RECORDED'] }, validUntil: { $lt: new Date() } });
  const ids = await c.gate_passes.find(due(), { projection: { _id: 1 } }).limit(200).toArray();
  for (const { _id } of ids) await tx(async (t) => {
    const p = await lockPass(t, _id);
    if (![...PENDING_STATUSES, 'ISSUED', 'RECORDED'].includes(p.status) || p.validUntil! >= new Date()) return;
    await setStatus(t, p, 'EXPIRED', null, 'Validity period ended');
    if (workflowMode(p.type) === 'APPROVAL_REQUIRED') await emit(t, 'PASS_EXPIRED', holders(p), eventInfo(p));
  });
  return ids.length;
}
