import QRCode from 'qrcode';
import { z } from 'zod';
import { ALL_TYPES, APPROVAL_TYPES, PASS_STATUSES, PENDING_STATUSES, TIME_ZONE, vehicleKey, workflowMode, type Direction, type PassType } from '../../../shared/domain.ts';
import { applies, FIELDS, ITEM_FIELDS, scrapLine, type Field } from '../../../shared/fields.ts';
import { oldDetails } from '../database/migrate.ts';
import { c, db, nextId, row, tx, type Tx } from '../database/db.ts';
import { can, pageQuery, route, type Ctx } from '../middleware/route.ts';
import type { User } from '../middleware/session.ts';
import { audit } from '../services/audit.ts';
import { emit } from '../services/events.ts';
import { passPdf } from '../services/pdf.ts';
import { getSettings } from '../services/settings.ts';
import { decrypt, encrypt } from '../utils/crypto.ts';
import { conflict, forbidden, invalid, notFound } from '../utils/errors.ts';
import { lang } from '../utils/language.ts';
import { and, between, contains, join, list, today } from '../utils/query.ts';
import { forgetUnfinished } from './saved.ts';
import { assignedTo, canDecide, respondBy } from '../workflows/approvals.ts';
import { incident } from '../workflows/movements.ts';
import { mayComplete, mayCorrect } from '../workflows/vehicles.ts';
import { eventInfo, holders, issueToken, lockPass, planRoute, requiresModule, setStatus, submitPass, type Pass } from '../workflows/lifecycle.ts';

/** Which gate passes a user may see. Used by every list, detail, report and attachment query. */
export const visiblePasses = (u: User) => ({ $or: [{ requesterId: u.id }, { status: { $ne: 'DRAFT' }, ...(!can(u, 'pass.view.all') && { $or: [
  ...(can(u, 'pass.view.department') ? [{ departmentId: { $in: u.departmentIds } }] : []),
  ...(can(u, 'gate.record') && u.gateIds.length ? [{ status: { $in: ['ISSUED', 'ACTIVE', 'COMPLETED', 'RECORDED'] }, gateId: { $in: [null, ...u.gateIds] } }] : []),
  ...(u.employeeId ? ['employee.employeeId', 'visitor.hostEmployeeId', 'responsibleEmployeeId'].map((k) => ({ [k]: u.employeeId })) : []),
  { 'approvals.decidedBy': u.id }, { recipients: u.id }, assignedTo(u)] }) }] });
/** Employees' supporting documents can be private (medical letters), so gate duty alone does not open them. */
const beyondGate = (u: User) => visiblePasses({ ...u, permissions: u.permissions.filter((k) => k !== 'gate.record') });
export const visibleDocuments = (u: User) => ({ $and: [visiblePasses(u), { $or: [{ type: { $ne: 'EMPLOYEE' } }, beyondGate(u)] }] });
export const overdue = () => ({ status: 'ACTIVE', returnRequired: true, returnDueAt: { $lt: new Date() } });
export const isOverdue = (p: any) => p.status === 'ACTIVE' && p.returnRequired && !!p.returnDueAt && p.returnDueAt < new Date();
export const passNames = () => [...join('users', 'requesterId', 'requesterName', 'displayName'), ...join('departments', 'departmentId', 'departmentName'), ...join('pass_reasons', 'reasonId', 'reasonName'), ...join('gates', 'gateId', 'gateName')];

/** Passes for this employee, and those they asked for. A pass requested for a colleague belongs to the colleague. */
async function passesOf(employeeId: number) {
  const account = await c.users.findOne({ employeeId }, { projection: { _id: 1 } });
  return { $or: [{ 'employee.employeeId': employeeId }, ...(account ? [{ requesterId: account._id, type: { $ne: 'EMPLOYEE' } }] : [])] };
}

const mine = (u: User) => ({ $or: [{ requesterId: u.id }, ...(u.employeeId ? [{ 'employee.employeeId': u.employeeId }] : [])] });
route('GET /passes', {
  summary: 'Search gate passes visible to me',
  query: z.object({ ...pageQuery, mine: z.enum(['true', 'false']).optional(), type: z.enum(ALL_TYPES).optional(),
    status: z.enum([...PASS_STATUSES, 'PENDING', 'OVERDUE', 'REVIEW']).optional(), departmentId: z.coerce.number().int().optional(), employeeId: z.coerce.number().int().optional(),
    from: z.iso.date().optional(), to: z.iso.date().optional(), sort: z.enum(['newest', 'oldest', 'starts']).default('newest') }),
  handler: async ({ user, query: q }) => {
    const match = and([visiblePasses(user),
      q.mine === 'true' && mine(user),
      q.type && { type: q.type },
      q.status && (q.status === 'PENDING' ? { status: { $in: PENDING_STATUSES } } : q.status === 'OVERDUE' ? overdue() : q.status === 'REVIEW' ? { needsReview: true } : { status: q.status }),
      q.departmentId && { departmentId: q.departmentId }, q.employeeId && (await passesOf(q.employeeId)), between('startsAt', q.from, q.to),
      // A pass number has its own index. Other text is looked for in every pass the person may see.
      q.q && (/^[a-z]{2,5}-\d{4}-\d+$/i.test(q.q) ? { passNo: { $regex: `^${q.q.toUpperCase()}` } } : { $or: ['passNo', 'title', 'employee.employeeNo', 'purpose', 'vehicleNo'].map((k) => ({ [k]: contains(q.q!) })) })]);
    const page = await list('gate_passes', match, q.sort === 'starts' ? { startsAt: 1, _id: 1 } : { _id: q.sort === 'oldest' ? 1 : -1 }, q, [...passNames(),
      { $project: { passNo: 1, type: 1, status: 1, purpose: 1, startsAt: 1, returnDueAt: 1, returnRequired: 1, createdAt: 1, title: 1, reasonName: 1, requesterName: 1, departmentName: 1, gateName: 1, firstDirection: 1, movementCount: 1, firstMovementAt: 1, lastMovementAt: 1 } }]);
    page.rows = page.rows.map((p: any) => ({ ...p, overdue: isOverdue(p) }));
    return page;
  },
});

const DAY = 86_400_000;
route('GET /calendar', {
  summary: 'Number of gate passes for each day and type, by the expected time, among those visible to me',
  query: z.object({ from: z.iso.date(), to: z.iso.date(), mine: z.enum(['true', 'false']).optional(), type: z.enum(ALL_TYPES).optional() })
    .refine((q) => Date.parse(q.to) >= Date.parse(q.from) && Date.parse(q.to) - Date.parse(q.from) <= 62 * DAY, { path: ['to'], message: 'Choose at most two months' }),
  handler: ({ user, query: q }) => c.gate_passes.aggregate([
    { $match: and([visiblePasses(user), q.mine === 'true' && mine(user), q.type && { type: q.type }, between('startsAt', q.from, q.to)]) },
    { $group: { _id: { day: { $dateToString: { date: '$startsAt', format: '%Y-%m-%d', timezone: TIME_ZONE } }, type: '$type' }, n: { $sum: 1 },
      overdue: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'ACTIVE'] }, '$returnRequired', { $gt: ['$returnDueAt', null] }, { $lt: ['$returnDueAt', new Date()] }] }, 1, 0] } } } },
    { $sort: { '_id.day': 1, n: -1, '_id.type': 1 } }, { $project: { _id: 0, day: '$_id.day', type: '$_id.type', n: 1, overdue: 1 } }]).toArray(),
});

const movementList = () => ({ $lookup: { from: 'gate_movements', localField: '_id', foreignField: 'passId', as: 'movements', pipeline: [{ $sort: { sequenceNo: 1 } }, ...join('gates', 'gateId', 'gate'), ...join('users', 'officerId', 'officer', 'displayName'),
  { $project: { _id: 0, id: '$_id', direction: 1, at: '$occurredAt', gate: 1, officer: 1, method: 1, note: 1, items: 1 } }] } });
/** The answers of a request as a list of labels and values, in the order of shared/fields.ts. */
function factsOf(p: any, names: Map<number, string>, see: { contacts: boolean; business: boolean }) {
  const d = p.details ?? {}, fields: Field[] = FIELDS[p.type as PassType] ?? [];
  const value = (f: Field) => {
    const v = f.key === 'vehicleNo' ? p.vehicleNo : f.key === 'responsibleEmployeeId' ? names.get(p.responsibleEmployeeId) : d[f.key];
    return v == null || v === '' ? null : f.kind === 'private' ? (see.contacts ? decrypt(v) : null) : f.kind === 'select' ? f.options!.find(([k]) => k === v)?.[1] : v;
  };
  return fields.filter((f) => see.business || !f.commercial).map((f) => ({ key: f.key, label: f.label, value: value(f), translate: f.kind === 'select' || f.kind === 'list' })).filter((f) => f.value != null);
}
/** `atGate` hides what an officer does not need to check. */
export async function passDetail(u: User, id: number, atGate = false): Promise<any> {
  const [[p], beyond] = await Promise.all([
    c.gate_passes.aggregate([{ $match: { _id: id, ...visiblePasses(u) } }, { $unset: 'qr' }, ...passNames(), ...join('employees', 'visitor.hostEmployeeId', 'hostName', 'fullName'), ...join('employees', 'responsibleEmployeeId', 'responsibleName', 'fullName'), movementList(),
      { $lookup: { from: 'gate_passes', localField: '_id', foreignField: 'linkedPassId', as: 'linked', pipeline: [{ $match: { status: { $ne: 'DRAFT' } } }, { $project: { _id: 0, id: '$_id', passNo: 1, type: 1, status: 1, title: 1 } }] } }, ...join('gate_passes', 'linkedPassId', 'vehiclePassNo', 'passNo'),
      { $set: { people: { $concatArrays: ['$approvals.decidedBy', '$approvals.onBehalfOf', '$history.actorId', { $ifNull: ['$recipients', []] }, ['$meter.startBy', '$meter.endBy', '$meter.reset.by'], { $ifNull: ['$meter.corrections.by', []] }, { $reduce: { input: '$approvals.assignees', initialValue: [], in: { $concatArrays: ['$$value', '$$this'] } } }] } } },
      { $lookup: { from: 'users', localField: 'people', foreignField: '_id', as: 'people', pipeline: [{ $project: { displayName: 1 } }] } },
      { $lookup: { from: 'attachments', localField: '_id', foreignField: 'passId', as: 'attachments', pipeline: [{ $sort: { _id: 1 } }, { $project: { _id: 0, id: '$_id', filename: 1, size: 1, mime: 1, meter: 1 } }] } }]).toArray(),
    c.gate_passes.countDocuments({ _id: id, ...beyondGate(u) })]);
  if (!p) throw notFound('Gate pass');
  const { people, hostName, responsibleName, details: _d, ...d } = p, si = lang() === 'si', name = (x: number | null) => people.find((y: any) => y._id === x)?.displayName ?? null;
  const own = p.requesterId === u.id, holder = own || (p.employee && p.employee.employeeId === u.employeeId), insider = beyond > 0 && !atGate;
  const contacts = own || (p.visitor ?? p).hostEmployeeId === u.employeeId || (!!u.employeeId && p.responsibleEmployeeId === u.employeeId) || can(u, ['gate.record', 'pass.view.all']);
  const money = !atGate && (own || can(u, 'scrap.finance') || p.approvals.some((a: any) => a.assignees.includes(u.id)));
  if (d.visitor) {
    const { contactEnc, ...v } = d.visitor;
    d.visitor = { ...v, hostName, contact: contactEnc && contacts ? decrypt(contactEnc) : null };
  }
  if (d.meter) d.meter = { ...d.meter, startBy: name(d.meter.startBy), endBy: name(d.meter.endBy), reset: d.meter.reset && { ...d.meter.reset, by: name(d.meter.reset.by) }, corrections: d.meter.corrections.map((x: any) => ({ ...x, by: name(x.by) })) };
  d.items = p.items.map(({ rate, value, ...i }: any) => (money ? { ...i, rate, value } : i));
  const active = p.status === 'ACTIVE', department = can(u, 'pass.view.all') || u.departmentIds.includes(p.departmentId), returning = can(u, 'pass.extend') && department && !own && active && p.type === 'RETURNABLE';
  return { ...row(d), overdue: isOverdue(p), workflowMode: workflowMode(p.type), facts: factsOf(p, new Map([[p.responsibleEmployeeId, responsibleName]]), { contacts, business: insider && (p.type !== 'SCRAP_SELLING' || money) }),
    attachments: p.type !== 'EMPLOYEE' || beyond ? p.attachments : [], saleValue: money && p.type === 'SCRAP_SELLING' ? Math.round(p.items.reduce((n: number, i: any) => n + (i.value ?? 0), 0) * 100) / 100 : null,
    recipients: p.recipients?.map((x: number) => ({ name: name(x), acknowledgedAt: p.acknowledged?.find((a: any) => a.userId === x)?.at ?? null })),
    sentBack: p.sentBack ? { note: p.sentBack.note, at: p.sentBack.at, by: name(p.sentBack.by) } : null,
    approvals: p.approvals.map((a: any) => ({ id: a.id, round: a.round ?? 1, dueAt: a.status === 'PENDING' ? respondBy(a) : null, escalatedAt: a.escalatedAt ?? null, name: (si && a.nameSi) || a.name, status: a.status, decidedBy: name(a.decidedBy), onBehalfOf: name(a.onBehalfOf), decidedAt: a.decidedAt, comment: a.comment, assignees: a.assignees.map(name), canDecide: canDecide(u, p, a) })),
    history: p.history.map((h: any) => ({ to: h.to, at: h.at, actor: name(h.actorId), note: h.note })),
    actions: {
      edit: own && p.status === 'DRAFT',
      duplicate: own && APPROVAL_TYPES.includes(p.type) && can(u, 'pass.create.' + p.type.toLowerCase()),
      cancel: own && ['DRAFT', ...PENDING_STATUSES, 'ISSUED', 'RECORDED'].includes(p.status),
      revoke: canRevoke(u, p) && ['ISSUED', 'ACTIVE'].includes(p.status) && workflowMode(p.type) === 'APPROVAL_REQUIRED',
      showQr: !!holder && ['ISSUED', 'ACTIVE'].includes(p.status) && workflowMode(p.type) === 'APPROVAL_REQUIRED',
      extend: returning, close: returning, completeJourney: mayComplete(u, p), correctMeter: mayCorrect(u, p), classify: !!p.needsReview && can(u, 'settings.manage'),
      acknowledge: !!p.recipients?.includes(u.id) && !p.acknowledged?.some((a: any) => a.userId === u.id),
      record: workflowMode(p.type) === 'NOTIFICATION_ONLY' && ['RECORDED', 'ACTIVE'].includes(p.status) && can(u, 'pass.create.temporary_guardroom') && u.gateIds.includes(p.gateId),
    } };
}
const canRevoke = (u: User, p: any) => can(u, 'pass.revoke') && (can(u, 'pass.view.all') || u.departmentIds.includes(p.departmentId));
route('GET /passes/:id', { summary: 'Gate pass details', handler: ({ user, id }) => passDetail(user, id()) });

route('GET /passes/:id/earlier', {
  summary: 'Earlier passes of the same person, for the people who decide', perm: ['approval.decide', 'pass.view.all'],
  handler: async ({ user, id }) => {
    const p = await c.gate_passes.findOne({ _id: id(), ...visiblePasses(user) });
    if (!p) throw notFound('Gate pass');
    const employeeId: number | null = p.employee?.employeeId ?? (await c.users.findOne({ _id: p.requesterId }, { projection: { employeeId: 1 } }))?.employeeId ?? null;
    // Whoever decides this request also sees a summary of the person's other passes in the same department, for example as a delegate.
    const deciding = p.approvals.some((a: any) => canDecide(user, p, a));
    const match = { $and: [{ _id: { $ne: p._id }, status: { $ne: 'DRAFT' } }, employeeId ? await passesOf(employeeId) : { requesterId: p.requesterId }, deciding ? { $or: [visiblePasses(user), { departmentId: p.departmentId }] } : visiblePasses(user)] };
    const [rows, total, recent] = await Promise.all([
      c.gate_passes.aggregate([{ $match: match }, { $sort: { _id: -1 } }, { $limit: 5 }, ...join('pass_reasons', 'reasonId', 'reasonName'),
        { $lookup: { from: 'gate_movements', localField: '_id', foreignField: 'passId', as: 'moves', pipeline: [{ $sort: { sequenceNo: 1 } }, { $project: { occurredAt: 1 } }] } },
        { $project: { passNo: 1, type: 1, status: 1, startsAt: 1, returnDueAt: 1, returnRequired: 1, reasonName: 1, first: { $first: '$moves.occurredAt' }, last: { $last: '$moves.occurredAt' }, moves: { $size: '$moves' } } }]).toArray(),
      c.gate_passes.countDocuments(match), c.gate_passes.countDocuments({ $and: [match, { startsAt: { $gte: new Date(Date.now() - 30 * 86400_000) } }] })]);
    const open = new Set((await c.gate_passes.find({ _id: { $in: rows.map((r) => r._id) }, ...visiblePasses(user) }, { projection: { _id: 1 } }).toArray()).map((r) => r._id));
    return { employeeId, total, recent, passes: rows.map(({ moves, first, last, ...r }: any) => ({ ...row(r), canOpen: open.has(r._id), overdue: isOverdue(r), wentAt: first ?? null, backAt: moves > 1 ? last : null, late: !!r.returnRequired && moves > 1 && !!r.returnDueAt && last > r.returnDueAt })) };
  },
});

// --- Create and edit -----------------------------------------------------------
const text = (max: number) => z.string().trim().min(1, 'Required').max(max);
const optional = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const ref = z.number({ error: 'Required' }).int().positive();
const decimal = (max = 9_999_999) => z.number().min(0, 'Cannot be negative').max(max).multipleOf(0.001);
/** Shape of the answers. Whether an answer is required depends on other answers and on settings, so missing() checks that. */
const shape = (fields: Field[]) => Object.fromEntries(fields.map((f) => [f.key, f.kind === 'number' ? (f.key === 'rate' ? z.number().min(0, 'Cannot be negative').max(99_999_999).multipleOf(0.01) : decimal()).nullish()
  : f.kind === 'employee' ? ref.nullish() : f.kind === 'select' ? z.enum(f.options!.map(([v]) => v) as [string]).nullish().or(z.literal('').transform(() => null)) : optional(f.kind === 'area' ? 500 : 200)]));
/** clientKey: chosen once by the form, so a request sent twice (double tap, lost answer) creates one draft. */
const common = { reasonId: ref, purpose: text(500), gateId: ref.nullish(), startsAt: z.coerce.date(), returnDueAt: z.coerce.date().nullish(), linkedPassNo: optional(30), clientKey: z.uuid().optional() };
const own: Partial<Record<PassType, object>> = {
  EMPLOYEE: { employeeId: ref.nullish() },
  VISITOR: { visitorName: text(150), company: z.string().trim().max(150).default(''), contact: optional(100), hostEmployeeId: ref, vehicleNo: optional(30) },
};
const passBody = z.discriminatedUnion('type', APPROVAL_TYPES.map((t) => z.object({ type: z.literal(t), ...common, ...own[t], ...shape(FIELDS[t]),
  ...(ITEM_FIELDS[t] && { items: z.array(z.object({ ...shape(ITEM_FIELDS[t]), quantity: decimal().nullish() })).min(1, 'Add at least one item').max(100) }) })) as any) as z.ZodType<any>;
/** Required answers that are missing, as field errors. */
export function missing(type: PassType, b: any) {
  const extra = getSettings()['fields.required'], lists = getSettings(), problems: { field: string; message: string }[] = [];
  const look = (fields: Field[], v: any, at = '', more: (f: Field) => boolean = () => false) => {
    for (const f of fields) {
      const x = v[f.key];
      if (!applies(f, v)) continue;
      if (x == null || x === '') { if (f.required || more(f)) problems.push({ field: at + f.key, message: 'Required' }); }
      else if (f.list && !lists[`lists.${f.list}`].split('\n').includes(x)) problems.push({ field: at + f.key, message: 'Choose one from the list' });
    }
  };
  look(FIELDS[type], b, '', (f) => extra.includes(`${type}.${f.key}`));
  (b.items ?? []).forEach((i: any, n: number) => look(ITEM_FIELDS[type]!, i, `items.${n}.`));
  return problems;
}
type Body = any;

/** One counter per prefix and year, shared by all servers. Old GP numbers stay as they are. */
export async function newNumber(type: PassType) {
  const series = `${getSettings()[`prefix.${type.toLowerCase() as 'visitor'}`]}-${today().slice(0, 4)}`;
  return `${series}-${String(await nextId('number:' + series)).padStart(6, '0')}`;
}
async function savePass(t: Tx, ctx: Pick<Ctx, 'user' | 'requestId' | 'ip'>, b: Body, existing?: Pass): Promise<{ id: number; repeated?: true }> {
  const u = ctx.user;
  if (!existing && b.clientKey) {
    const before = await c.gate_passes.findOne({ requesterId: u.id, clientKey: b.clientKey }, { ...t.o, projection: { _id: 1 } });
    if (before) return { id: before._id, repeated: true };
  }
  if (!can(u, 'pass.create.' + b.type.toLowerCase())) throw forbidden();
  requiresModule(b.type);
  const reason = await c.pass_reasons.findOne({ _id: b.reasonId, passType: b.type, isActive: true }, t.o);
  if (!reason) throw invalid('Choose a reason.', [{ field: 'reasonId', message: 'Choose a reason' }]);
  if (b.gateId && !(await c.gates.findOne({ _id: b.gateId, isActive: true }, t.o))) throw invalid('Choose an active gate.', [{ field: 'gateId', message: 'Choose an active gate' }]);
  const type: PassType = b.type;
  // Scrap sold by weight: the quantity is what the scales say.
  if (type === 'SCRAP_SELLING') for (const [n, i] of b.items.entries()) {
    if ((i.tareWeight ?? 0) > 0 && !i.grossWeight) throw invalid('Enter the gross weight.', [{ field: `items.${n}.grossWeight`, message: 'Required' }]);
    if (i.grossWeight && (i.tareWeight ?? 0) >= i.grossWeight) throw invalid('The tare weight must be lower than the gross weight.', [{ field: `items.${n}.tareWeight`, message: 'Too high' }]);
    Object.assign(i, scrapLine(i));
  }
  const problems = missing(type, b);
  for (const [n, i] of (b.items ?? []).entries()) if (i.quantity !== undefined && i.quantity !== null && i.quantity <= 0) problems.push({ field: `items.${n}.quantity`, message: 'Must be more than 0' });
  if (problems.length) throw invalid('Some fields need attention.', problems);
  // Visitors have to leave again, returnable goods have to come back, and a vehicle journey has to be completed.
  const returns = ['VISITOR', 'VEHICLE', 'RETURNABLE'].includes(type) || (type === 'EMPLOYEE' && reason.returnRequired);
  if (returns && !b.returnDueAt) throw invalid('Enter when the return or departure is expected.', [{ field: 'returnDueAt', message: 'Required' }]);
  const days = getSettings()['return.max_days'];
  if (type === 'RETURNABLE' && days && b.returnDueAt.getTime() > b.startsAt.getTime() + days * 86_400_000) throw invalid('Items must come back within {days} days.', [{ field: 'returnDueAt', message: 'Too late' }], { days });
  if (returns && b.returnDueAt! <= b.startsAt) throw invalid('The return must be later than the start.', [{ field: 'returnDueAt', message: 'Must be later than the start' }]);

  const activeEmployee = async (id: number | null | undefined, field: string) => {
    const e = id && (await c.employees.findOne({ _id: id, status: 'ACTIVE' }, t.o));
    if (!e) throw invalid('Choose an active employee.', [{ field, message: 'Choose an active employee' }]);
    return e;
  };
  let departmentId: number, subject: any;
  if (b.type === 'EMPLOYEE') {
    if (b.employeeId && b.employeeId !== u.employeeId && !can(u, 'pass.create.on_behalf')) throw forbidden('You can only request employee passes for yourself.');
    if (!b.employeeId && !u.employeeId) throw invalid('Your account is not linked to an employee record. Ask an administrator.');
    subject = await activeEmployee(b.employeeId ?? u.employeeId, 'employeeId');
    departmentId = subject.departmentId;
  } else if (b.type === 'VISITOR') departmentId = (await activeEmployee(b.hostEmployeeId, 'hostEmployeeId')).departmentId;
  else {
    if (!u.employeeId) throw invalid('Your account is not linked to an employee record. Ask an administrator.');
    departmentId = (await activeEmployee(u.employeeId, 'reasonId')).departmentId;
    await activeEmployee(b.responsibleEmployeeId, 'responsibleEmployeeId');
  }
  if (type === 'VEHICLE') {
    if (b.ownership === 'COMPANY_VEHICLE' && b.trip !== 'RETURNS') throw invalid('Company vehicles come back.', [{ field: 'trip', message: 'Company vehicles come back.' }]);
    const known = await c.vehicles.findOne({ key: vehicleKey(b.vehicleNo) }, t.o);
    if (known && known.ownership !== b.ownership) throw invalid('The vehicle list has this vehicle under the other ownership type.', [{ field: 'ownership', message: 'Does not match the vehicle list' }]);
    if (known && !known.isActive) throw invalid('This vehicle is not active in the vehicle list.', [{ field: 'vehicleNo', message: 'Not active' }]);
  }
  const linked = b.linkedPassNo && type !== 'VEHICLE' ? await c.gate_passes.findOne({ passNo: b.linkedPassNo.toUpperCase(), type: 'VEHICLE', status: { $in: [...PENDING_STATUSES, 'DRAFT', 'ISSUED', 'ACTIVE'] }, ...visiblePasses(u) }, { ...t.o, projection: { _id: 1 } }) : null;
  if (b.linkedPassNo && type !== 'VEHICLE' && !linked) throw invalid('That vehicle gate pass was not found or is closed.', [{ field: 'linkedPassNo', message: 'Not found' }]);
  const first: Direction = type === 'VISITOR' || b.trip === 'ARRIVES_FIRST' || (b.direction === 'IN' && ['RETURNABLE', 'NON_RETURNABLE'].includes(type)) ? 'IN' : 'OUT';
  // Answers that only apply to another choice are not kept.
  const answers = FIELDS[type].filter((f) => applies(f, b) && !['vehicleNo', 'responsibleEmployeeId'].includes(f.key) && b[f.key] != null);
  const shared = { departmentId, reasonId: b.reasonId, purpose: b.purpose, gateId: b.gateId ?? null, firstDirection: first, returnRequired: returns, startsAt: b.startsAt, returnDueAt: returns ? b.returnDueAt! : null,
    details: Object.fromEntries(answers.map((f) => [f.key, f.kind === 'private' ? encrypt(b[f.key]) : b[f.key]])), responsibleEmployeeId: b.responsibleEmployeeId ?? null,
    vehicleNo: b.vehicleNo ?? null, vehicleKey: b.vehicleNo ? vehicleKey(b.vehicleNo) : null, linkedPassId: linked?._id ?? null,
    items: (b.items ?? []).map((x: any, i: number) => ({ id: i + 1, lineNo: i + 1, ...x, returnedQty: 0 })) };
  const own = type === 'EMPLOYEE' ? { title: subject.fullName, employee: { employeeId: subject._id, employeeNo: subject.employeeNo, fullName: subject.fullName, designation: subject.designation } }
    : type === 'VISITOR' ? { title: b.visitorName, visitor: { visitorName: b.visitorName, company: b.company, contactEnc: b.contact && encrypt(b.contact), hostEmployeeId: b.hostEmployeeId, vehicleNo: b.vehicleNo, badgeNo: null } }
    : { title: { VEHICLE: b.vehicleNo, SCRAP_SELLING: b.buyer, SHIPMENT: b.shipmentNo }[type as string] ?? b.party };
  const id = existing?._id ?? (await nextId('gate_passes'));
  if (existing) Object.assign(existing, shared, own);
  else {
    const now = new Date(), passNo = await newNumber(type);
    await t.add('gate_passes', { _id: id, passNo, type: b.type, status: 'DRAFT', requesterId: u.id, ...(b.clientKey && { clientKey: b.clientKey }), ...shared, ...own, approvals: [], qr: [], history: [{ from: null, to: 'DRAFT', at: now, actorId: u.id, note: null }],
      validFrom: null, validUntil: null, submittedAt: null, issuedAt: null, completedAt: null, closedReason: null, overdueNotifiedAt: null, dueSoonNotifiedAt: null,
      movementCount: 0, firstMovementAt: null, lastMovementAt: null, firstGateId: null, createdAt: now, updatedAt: now });
  }
  if (existing || b.clientKey) await forgetUnfinished(t, u.id, type, existing?._id ?? 0);
  await audit(t, ctx, existing ? 'pass.update' : 'pass.create', 'gate_pass', id, b);
  return { id };
}

const canCreate = APPROVAL_TYPES.map((t) => 'pass.create.' + t.toLowerCase());
route('POST /passes', {
  summary: 'Create a draft gate pass. Sent again with the same clientKey, it returns the first draft.', perm: canCreate, body: passBody,
  handler: ({ body, ...ctx }) => tx((t) => savePass(t, ctx, structuredClone(body))).catch(async (e) => {
    // Two copies at the same moment: the unique index lets one in; the other gets the same answer.
    const first = e.code === 11000 && body.clientKey && (await c.gate_passes.findOne({ requesterId: ctx.user.id, clientKey: body.clientKey }, { projection: { _id: 1 } }));
    if (first) return { id: first._id, repeated: true as const };
    throw e;
  }),
});

route('GET /approval-route', {
  summary: 'Who would decide a request, before it is saved or submitted. A step without people cannot be submitted.', perm: canCreate,
  query: z.object({ type: z.enum(APPROVAL_TYPES), employeeId: z.coerce.number().int().optional(), hostEmployeeId: z.coerce.number().int().optional() }),
  handler: ({ user: u, query: q }) => tx(async (t) => {
    if (!can(u, 'pass.create.' + q.type.toLowerCase())) throw forbidden();
    requiresModule(q.type);
    const subjectId = q.type === 'VISITOR' ? q.hostEmployeeId : q.type === 'EMPLOYEE' ? q.employeeId ?? u.employeeId : u.employeeId;
    if (q.type === 'EMPLOYEE' && subjectId !== u.employeeId && !can(u, 'pass.create.on_behalf')) throw forbidden('You can only request employee passes for yourself.');
    const e = subjectId && (await c.employees.findOne({ _id: subjectId, status: 'ACTIVE' }, t.o));
    if (!e) throw invalid('Choose an active employee.');
    const account = q.type === 'EMPLOYEE' ? await c.users.findOne({ employeeId: e._id }, { ...t.o, projection: { _id: 1 } }) : null;
    const { steps } = await planRoute(t, { type: q.type, departmentId: e.departmentId, requesterId: u.id, requesterEmployeeId: u.employeeId, subjectUserId: account?._id ?? null,
      ...(q.type === 'EMPLOYEE' && { employee: { employeeId: e._id } }), ...(q.type === 'VISITOR' && { visitor: { hostEmployeeId: e._id } }) });
    const people = await c.users.find({ _id: { $in: steps.flatMap((s) => s.assignees) } }, { ...t.o, projection: { displayName: 1 } }).toArray();
    return { steps: steps.map(({ step, assignees }) => ({ name: (lang() === 'si' && step.nameSi) || step.name, people: assignees.map((id) => people.find((p) => p._id === id)?.displayName ?? '') })) };
  }),
});

/** The answers of an earlier pass as a new request body, starting soon and lasting as long as the original. */
function bodyOf(p: Pass) {
  const decryptIf = (f: Field, v: any) => (f.kind === 'private' && v ? decrypt(v) : v);
  const details = Object.fromEntries(FIELDS[p.type].filter((f) => p.details?.[f.key] != null).map((f) => [f.key, decryptIf(f, p.details[f.key])]));
  const startsAt = new Date(Math.ceil((Date.now() + 10 * 60_000) / 60_000) * 60_000), span = p.returnDueAt ? p.returnDueAt.getTime() - p.startsAt.getTime() : 0;
  const itemFields = ITEM_FIELDS[p.type];
  return { type: p.type, reasonId: p.reasonId, purpose: p.purpose, gateId: p.gateId, startsAt, returnDueAt: p.returnDueAt ? new Date(startsAt.getTime() + span) : null, ...details,
    vehicleNo: p.vehicleNo ?? null, responsibleEmployeeId: p.responsibleEmployeeId ?? null,
    ...(p.type === 'EMPLOYEE' && { employeeId: p.employee?.employeeId }),
    ...(p.type === 'VISITOR' && { visitorName: p.visitor.visitorName, company: p.visitor.company ?? '', contact: p.visitor.contactEnc ? decrypt(p.visitor.contactEnc) : null, hostEmployeeId: p.visitor.hostEmployeeId, vehicleNo: p.visitor.vehicleNo ?? null }),
    ...(itemFields && { items: p.items.map((i: any) => ({ ...Object.fromEntries(itemFields.map((f) => [f.key, i[f.key] ?? null])), quantity: i.quantity })) }) };
}
route('POST /passes/:id/duplicate', {
  summary: 'Copy one of my passes into a new draft. Everything is checked again as for a new request.', perm: canCreate,
  handler: ({ id, ...ctx }) => tx(async (t) => {
    const p = await lockPass(t, id());
    if (p.requesterId !== ctx.user.id) throw notFound('Gate pass');
    if (!APPROVAL_TYPES.includes(p.type as any)) throw invalid('This kind of pass cannot be copied. Start a new request.');
    const parsed = passBody.safeParse(bodyOf(p));
    if (!parsed.success) throw invalid('This pass cannot be copied any more. Start a new request.');
    const made = await savePass(t, ctx, parsed.data);
    await audit(t, ctx, 'pass.duplicated', 'gate_pass', made.id, { from: p._id });
    return made;
  }),
});

async function ownDraft(t: Tx, user: User, id: number) {
  const p = await lockPass(t, id);
  if (p.requesterId !== user.id) throw notFound('Gate pass');
  if (p.status !== 'DRAFT') throw conflict('Only drafts can be changed.');
  return p;
}
route('PUT /passes/:id', {
  summary: 'Edit a draft', perm: canCreate, body: passBody,
  handler: ({ body, id, ...ctx }) => tx(async (t) => {
    const p = await ownDraft(t, ctx.user, id());
    if (p.type !== body.type) throw invalid('The pass type cannot be changed.');
    return savePass(t, ctx, structuredClone(body), p);
  }),
});
route('POST /passes/:id/submit', {
  summary: 'Submit a draft for approval',
  handler: ({ id, ...ctx }) => tx(async (t) => {
    const p = await ownDraft(t, ctx.user, id());
    await submitPass(t, p, ctx);
    return { status: p.status };
  }),
});
route('POST /passes/:id/cancel', {
  summary: 'Cancel my request or unused pass', body: z.object({ reason: z.string().trim().max(300).default('') }),
  handler: ({ id, body, ...ctx }) => tx(async (t) => {
    const p = await lockPass(t, id());
    if (p.requesterId !== ctx.user.id) throw notFound('Gate pass');
    if (workflowMode(p.type) === 'NOTIFICATION_ONLY' && body.reason.length < 5) throw invalid('Give the reason', [{ field: 'reason', message: 'Give the reason' }]);
    await setStatus(t, p, 'CANCELLED', ctx, body.reason || 'Cancelled by requester');
  }),
});
route('POST /passes/:id/revoke', {
  summary: 'Revoke an issued or active pass', perm: 'pass.revoke', body: z.object({ reason: text(300) }),
  handler: ({ id, body, ...ctx }) => tx(async (t) => {
    const p = await lockPass(t, id());
    if (!canRevoke(ctx.user, p)) throw notFound('Gate pass');
    await setStatus(t, p, 'REVOKED', ctx, body.reason);
    await emit(t, 'PASS_REVOKED', holders(p), eventInfo(p, { note: body.reason }));
  }),
});

// --- Returns --------------------------------------------------------------------
async function openReturn(t: Tx, user: User, id: number) {
  const p = await lockPass(t, id);
  if (p.type !== 'RETURNABLE' || p.status !== 'ACTIVE' || p.requesterId === user.id || !(can(user, 'pass.view.all') || user.departmentIds.includes(p.departmentId))) throw notFound('Open returnable pass');
  return p;
}
route('POST /passes/:id/extend', {
  summary: 'Give items more time to come back', perm: 'pass.extend', body: z.object({ returnDueAt: z.coerce.date(), reason: text(300) }),
  handler: ({ id, body, ...ctx }) => tx(async (t) => {
    const p = await openReturn(t, ctx.user, id()), before = p.returnDueAt;
    if (body.returnDueAt <= new Date() || body.returnDueAt <= before!) throw invalid('Choose a later date than the current one.', [{ field: 'returnDueAt', message: 'Choose a later date than the current one.' }]);
    Object.assign(p, { returnDueAt: body.returnDueAt, overdueNotifiedAt: null, dueSoonNotifiedAt: null });
    p.history.push({ from: p.status, to: p.status, at: new Date(), actorId: ctx.user.id, note: body.reason });
    await audit(t, ctx, 'pass.extended', 'gate_pass', p._id, body, { returnDueAt: before });
  }),
});
route('POST /passes/:id/close', {
  summary: 'Close a returnable pass although items are missing. Opens an incident.', perm: 'pass.extend', body: z.object({ reason: z.string().trim().min(10, 'Explain what happened to the items').max(500) }),
  handler: ({ id, body, ...ctx }) => tx(async (t) => {
    const p = await openReturn(t, ctx.user, id()), lost = p.items.filter((i) => i.returnedQty < i.quantity);
    for (const i of lost) i.missingQty = Math.round((i.quantity - i.returnedQty) * 1000) / 1000;
    await incident(t, ctx.user.id, p, p.gateId, 'Items did not come back', lost.map((i) => `${i.missingQty} ${i.uom} ${i.description}`).join('; ') + '. ' + body.reason);
    await setStatus(t, p, 'COMPLETED', ctx, body.reason);
  }),
});
route('POST /passes/:id/classify', {
  summary: 'Decide the official type of an old pass that could not be classified', perm: 'settings.manage', body: z.object({ type: z.enum(['RETURNABLE', 'NON_RETURNABLE']) }),
  handler: ({ id, body, ...ctx }) => tx(async (t) => {
    const p = await lockPass(t, id());
    if (!p.needsReview) throw notFound('Unclassified pass');
    await audit(t, ctx, 'pass.classified', 'gate_pass', p._id, body, { type: p.type });
    Object.assign(p, oldDetails(p, body.type));
  }),
});

// --- Digital pass ----------------------------------------------------------------
async function qrFor(u: User, id: number) {
  const [pass, stored] = await Promise.all([passDetail(u, id), c.gate_passes.findOne({ _id: id }, { projection: { qr: 1 } })]);
  if (!pass.actions.showQr) throw forbidden('Only the pass holder can open the QR code, and only while the pass is valid.');
  const k = stored!.qr.find((x: any) => !x.revokedAt);
  if (!k) throw notFound('QR code');
  return { pass, content: 'GPMS1:' + decrypt(k.enc) };
}
route('GET /passes/:id/qr', {
  summary: 'QR code for the pass holder',
  handler: async ({ user, id, res }) => {
    res.set('Cache-Control', 'no-store');
    const { content } = await qrFor(user, id());
    return { image: await QRCode.toDataURL(content, { margin: 1, width: 480, errorCorrectionLevel: 'M' }) };
  },
});
route('POST /passes/:id/qr/rotate', {
  summary: 'Replace the QR code; old copies stop working',
  handler: ({ user, id, ...ctx }) => tx(async (t) => {
    const p = await lockPass(t, id());
    if (!holders(p).includes(user.id) || !['ISSUED', 'ACTIVE'].includes(p.status)) throw notFound('Gate pass');
    issueToken(p); // a scan of the old code that is still waiting for confirmation stops working too
    await audit(t, { user, ...ctx }, 'pass.qr_rotated', 'gate_pass', p._id);
  }),
});
route('GET /passes/:id/pdf', {
  summary: 'Printable PDF gate pass',
  handler: async ({ user, id, res, requestId, ip }) => {
    const { pass, content } = await qrFor(user, id());
    await audit(db, { user, requestId, ip }, 'pass.pdf', 'gate_pass', pass.id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${pass.passNo}.pdf"`, 'Cache-Control': 'no-store' });
    res.send(await passPdf(pass, await QRCode.toBuffer(content, { margin: 1, width: 600 })));
  },
});
