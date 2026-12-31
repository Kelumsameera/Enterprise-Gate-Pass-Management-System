// Gate verification and movement recording. Verification never changes a pass;
// a movement needs a fresh, single-use verification made by the same officer at the same gate.
import { z } from 'zod';
import { opposite, PASS_TYPES, PENDING_STATUSES, vehicleKey, workflowMode, type Direction } from '../../../shared/domain.ts';
import { randomUUID } from 'node:crypto';
import { config } from '../config/config.ts';
import { c, db, nextId, row, tx, type Tx } from '../database/db.ts';
import { can, route } from '../middleware/route.ts';
import { sharedLimit } from '../middleware/rate-limit.ts';
import type { User } from '../middleware/session.ts';
import { isOverdue, passDetail } from '../modules/passes.ts';
import { audit } from '../services/audit.ts';
import { usersWith } from '../services/access.ts';
import { emit, live } from '../services/events.ts';
import { getSettings } from '../services/settings.ts';
import { sha256 } from '../utils/crypto.ts';
import { AppError, conflict, forbidden, invalid, notFound } from '../utils/errors.ts';
import { lang, tr } from '../utils/language.ts';
import { and, clock, contains, day, join, today } from '../utils/query.ts';
import { eventInfo, holders, lockPass, setStatus, type Pass } from './lifecycle.ts';
import { awaitsCompletion, endJourney, reading, readingFor, startJourney } from './vehicles.ts';

const VERIFY_SECONDS = 120;
/** How an officer found a pass without its QR code. */
const LOOKUPS = ['EMPLOYEE_NUMBER', 'VEHICLE_NUMBER', 'PASS_REFERENCE', 'VISITOR_NAME'] as const;

export async function officerGate(t: Tx, user: User, gateId: number) {
  if (!config.gateMovements) throw forbidden('This server does not record gate movements. Use the system at the gate.');
  if (!user.gateIds.includes(gateId)) throw forbidden('You are not assigned to this gate.');
  const g = await c.gates.findOne({ _id: gateId }, t.o), now = clock();
  if (!g?.isActive) throw forbidden('This gate is not active.');
  const open = !g.opensAt || (g.opensAt <= g.closesAt ? now >= g.opensAt && now <= g.closesAt : now >= g.opensAt || now <= g.closesAt);
  return { ...g, open };
}

const STATUS_REFUSAL: Record<string, [string, string]> = {
  EXPIRED: ['EXPIRED', 'This pass has expired.'],
  REVOKED: ['REVOKED', 'This pass was revoked. Do not allow passage.'],
  CANCELLED: ['CANCELLED', 'This pass was cancelled.'],
  REJECTED: ['REJECTED', 'This request was rejected.'],
  COMPLETED: ['ALREADY_USED', 'This pass has already been used.'],
};

/** Decides the next allowed movement, or why there is none. */
function nextMovement(p: Pass, gate: any): { refuse: [string, string] } | { direction: Direction; sequenceNo: number } {
  if (workflowMode(p.type) === 'NOTIFICATION_ONLY') return { refuse: ['NOTIFICATION_ONLY', 'This is an information record, not an approved gate pass. It does not allow passage.'] };
  // Someone who is outside when their pass is revoked still has to come in.
  if (p.status === 'REVOKED' && p.firstDirection === 'OUT' && p.movementCount === 1 && p.returnRequired) return { refuse: ['REVOKED_OUTSIDE', 'This pass was revoked while its holder was outside. Follow the emergency gate procedure for a safe return and report an incident.'] };
  if (awaitsCompletion(p)) return { refuse: ['AWAITING_COMPLETION', 'This vehicle has left and does not come back. Complete the journey with the final meter reading.'] };
  if (p.status !== 'ISSUED' && p.status !== 'ACTIVE') return { refuse: STATUS_REFUSAL[p.status] ?? ['NOT_APPROVED', 'This pass is not approved yet.'] };
  const s = getSettings(), now = new Date();
  if (p.status === 'ISSUED' && now < p.validFrom!) return { refuse: ['NOT_YET_VALID', 'This pass is not valid yet.'] };
  if (p.status === 'ISSUED' && now > p.validUntil!) return { refuse: STATUS_REFUSAL.EXPIRED };
  if (p.lastMovementAt && now.getTime() - p.lastMovementAt.getTime() < s['gate.min_seconds_between_movements'] * 1000) return { refuse: ['DUPLICATE_SCAN', 'A movement was recorded for this pass a moment ago.'] };
  const direction = p.status === 'ISSUED' ? p.firstDirection : opposite(p.firstDirection);
  if (p.gateId && p.gateId !== gate._id) return { refuse: ['WRONG_GATE', 'This pass is not authorised for this gate.'] };
  if (gate.direction !== 'BOTH' && gate.direction !== direction) return { refuse: ['WRONG_DIRECTION', direction === 'IN' ? 'This gate does not allow entry.' : 'This gate does not allow exit.'] };
  if (s['gate.enforce_operating_hours'] && !gate.open) return { refuse: ['GATE_CLOSED', 'This gate is outside its operating hours.'] };
  return { direction, sequenceNo: p.movementCount + 1 };
}

/** True when the officer is the person who passes the gate on this pass: its holder, the person responsible for it (driver, carrier)
 * or the subject of a guardroom record. Nobody guards their own movement. Asking for a pass is not enough: officers register walk-in visitors. */
export const ownPass = (p: { employee?: { employeeId: number } | null; responsibleEmployeeId?: number | null; recordedEmployeeId?: number | null }, officer: Pick<User, 'employeeId'>) =>
  !!officer.employeeId && [p.employee?.employeeId, p.responsibleEmployeeId, p.recordedEmployeeId].includes(officer.employeeId);
const SELF: [string, string] = ['SELF_MOVEMENT', 'This is your own pass. Another officer must record your movement.'];

/** The same decision for QR codes and for passes found by a number. */
async function decide(t: Tx, p: Pass, gate: any, officer: User) {
  if (ownPass(p as any, officer)) return { refuse: SELF };
  const next = nextMovement(p, gate);
  // Someone who left the company keeps the right to come back in, not to go out on an old pass.
  if (!('refuse' in next) && p.employee && next.direction === 'OUT' && next.sequenceNo === 1 && !(await c.employees.findOne({ _id: p.employee.employeeId, status: 'ACTIVE' }, t.o)))
    return { refuse: ['EMPLOYEE_INACTIVE', 'This employee is no longer active. Do not allow passage.'] as [string, string] };
  return next;
}

route('POST /gate/verify', {
  summary: 'Verify a QR code or a looked-up pass. Records nothing.', perm: 'gate.record',
  body: z.object({ gateId: z.number().int(), code: z.string().trim().max(200).optional(), passId: z.number().int().optional(), lookup: z.enum(LOOKUPS).optional() })
    .refine((b) => !!b.code !== !!b.passId, { path: ['code'], message: 'Scan a code or choose a pass' }),
  handler: async ({ body, user, requestId, ip }) => {
    await sharedLimit('verify:' + user.id, 120, 60); // counted in the database: the same for every server the officer reaches
    const method = body.code ? 'QR' : 'MANUAL', verificationMethod = body.code ? 'QR' : body.lookup ?? 'PASS_REFERENCE';
    if (method === 'MANUAL' && !getSettings()['gate.allow_manual_lookup']) throw forbidden('Manual lookup is turned off. Scan the QR code.');
    const qrHash = body.code ? sha256(body.code.replace(/^GPMS1:/, '')) : null;
    const [gate, p] = await Promise.all([officerGate(db, user, body.gateId), c.gate_passes.findOne(qrHash ? { 'qr.hash': qrHash } : { _id: body.passId })]);
    const refuse = async ([code, message]: [string, string], extra = {}) => {
      await audit(db, { user, requestId, ip }, 'gate.verify_refused', 'gate_pass', p?._id ?? null, { code, method, verificationMethod, gateId: gate._id });
      return { ok: false as const, code, message: tr(message), ...extra };
    };
    if (!p) return refuse(['UNKNOWN', qrHash ? 'This QR code is not a valid gate pass.' : 'Gate pass not found.']);
    // A replaced code is refused, but the code of a closed pass reports why that pass closed.
    if (qrHash && ['ISSUED', 'ACTIVE'].includes(p.status) && p.qr.find((k: any) => k.hash === qrHash).revokedAt) return refuse(['CODE_REPLACED', 'This QR code was replaced by a newer one.']);
    const next = await decide(db, p as Pass, gate, user);
    if ('refuse' in next) return refuse(next.refuse, { passNo: p.passNo, passId: p._id, status: p.status });

    const v = { _id: randomUUID(), passId: p._id, gateId: gate._id, officerId: user.id, method, verificationMethod, qrHash, sequenceNo: next.sequenceNo, createdAt: new Date(), expiresAt: new Date(Date.now() + VERIFY_SECONDS * 1000), movementId: null };
    const [full, photo] = await Promise.all([
      passDetail({ ...user, permissions: [...user.permissions, 'pass.view.all'] }, p._id, true),
      p.employee && identityPhoto(p.employee.employeeId),
      c.gate_verifications.insertOne(v),
      audit(db, { user, requestId, ip }, 'gate.verified', 'gate_pass', p._id, { method, verificationMethod, gateId: gate._id, direction: next.direction })]);
    const { passNo, type, status, title, purpose, reasonName, departmentName, startsAt, returnDueAt, employee, visitor, facts, items, overdue, meter, linked, vehicleNo, returnRequired, firstDirection, movementCount, firstMovementAt, lastMovementAt } = full;
    const need = readingFor(p as Pass, next.direction);
    return { ok: true, verificationId: v._id, expiresAt: v.expiresAt, serverTime: new Date(), seconds: VERIFY_SECONDS, method, verificationMethod, direction: next.direction, isReturn: next.sequenceNo > 1, outsideHours: !gate.open, photo, reading: need && { need, start: meter?.start ?? null, reset: meter?.reset ?? null, photoRequired: getSettings()['vehicle.require_meter_photo'] },
      pass: { id: p._id, passNo, type, status, title, purpose, reasonName, departmentName, startsAt, returnDueAt, employee, visitor, vehicleNo, facts, items, overdue, meter, linked, returnRequired, firstDirection, movementCount, firstMovementAt, lastMovementAt } };
  },
});
/** The photo HR took identifies a person. A photo people set themselves does not, so it is labelled. */
async function identityPhoto(employeeId: number) {
  const official = await c.attachments.findOne({ employeeId }, { projection: { _id: 1 } });
  if (official) return { id: official._id, verified: true };
  const u = await c.users.findOne({ employeeId }, { projection: { _id: 1 } }), own = u && (await c.attachments.findOne({ userId: u._id }, { projection: { _id: 1 } }));
  return own ? { id: own._id, verified: false } : null;
}

route('POST /gate/movements', {
  summary: 'Confirm the physical movement for a verification. Safe to repeat.', perm: 'gate.record',
  body: z.object({ verificationId: z.uuid(), identityChecked: z.boolean().default(false), note: z.string().trim().max(300).default(''), badgeNo: z.string().trim().max(30).default(''), badgeReturned: z.boolean().default(false), reading: reading.optional(), photoId: z.number().int().nullish(),
    items: z.array(z.object({ itemId: z.number().int(), quantity: z.number().min(0).multipleOf(0.001), damaged: z.boolean().default(false) })).default([]) }),
  handler: async ({ body: b, ...ctx }) => tx(async (t) => {
    const v = await c.gate_verifications.findOne({ _id: b.verificationId, officerId: ctx.user.id }, t.o);
    if (!v) throw notFound('Verification');
    if (v.movementId) return { movementId: v.movementId, repeated: true }; // retry after a lost response
    const timedOut = () => new AppError(410, 'VERIFICATION_EXPIRED', 'This verification timed out. Scan the pass again.');
    if (v.expiresAt < new Date()) throw timedOut();
    const gate = await officerGate(t, ctx.user, v.gateId), p = await lockPass(t, v.passId), next = await decide(t, p, gate, ctx.user);
    if ('refuse' in next) throw conflict(next.refuse[1], next.refuse[0]);
    if (next.sequenceNo !== v.sequenceNo) throw conflict('This movement was already recorded. Scan the pass again.', 'ALREADY_RECORDED');
    // The QR code was replaced after this scan.
    if (v.qrHash && !p.qr.some((k) => k.hash === v.qrHash && !k.revokedAt)) throw timedOut();
    if (v.method === 'MANUAL' && !b.identityChecked) throw invalid('Confirm that you checked the person\'s identity.', [{ field: 'identityChecked', message: 'Required without a QR code' }]);

    const { items } = p, need = readingFor(p, next.direction), tolerance = p.type === 'SCRAP_SELLING' ? getSettings()['gate.scrap_tolerance_percent'] / 100 : 0;
    const qty = new Map(b.items.map((i) => [i.itemId, i.quantity]));
    const moved = items.map((item) => ({ item, ...item, moving: qty.get(item.id) ?? 0, remaining: Math.round((item.quantity - item.returnedQty) * 1000) / 1000 }));
    const isReturn = p.status === 'ACTIVE';
    if (items.length) {
      if ([...qty.keys()].some((k) => !items.some((i) => i.id === k))) throw invalid('An item does not belong to this pass.');
      for (const i of moved) {
        if (!isReturn && Math.abs(i.moving - i.quantity) > i.quantity * tolerance) throw invalid('"{item}": counted {counted}, approved {approved} {uom}. The quantity must match.', [{ field: 'items', message: 'Quantity mismatch' }], { item: i.description, counted: i.moving, approved: i.quantity, uom: i.uom });
        if (isReturn && i.moving > i.remaining) throw invalid('"{item}": only {remaining} {uom} still to come back.', [{ field: 'items', message: 'Too many' }], { item: i.description, remaining: i.remaining, uom: i.uom });
      }
      if (!moved.some((i) => i.moving > 0)) throw invalid('Enter the quantity that is moving.');
    }
    const moving = moved.filter((i) => i.moving > 0), now = new Date(), damaged = new Set(b.items.filter((i) => i.damaged && isReturn && i.quantity > 0).map((i) => i.itemId)), movementId = await nextId('gate_movements', 20);
    await t.add('gate_movements', { _id: movementId, passId: p._id, passNo: p.passNo, type: p.type, departmentId: p.departmentId, sequenceNo: next.sequenceNo, gateId: gate._id, direction: next.direction, officerId: ctx.user.id,
      method: v.method, verificationMethod: v.verificationMethod, note: b.note || null, occurredAt: now, items: moving.map((i) => ({ itemId: i.id, quantity: i.moving, ...(damaged.has(i.id) && { damaged: true }) })) });
    if (isReturn) for (const i of moving) {
      i.item.returnedQty = Math.round((i.item.returnedQty + i.moving) * 1000) / 1000;
      if (damaged.has(i.id)) i.item.damagedQty = Math.round(((i.item.damagedQty ?? 0) + i.moving) * 1000) / 1000;
      if (i.moving === i.remaining) i.item.returnedAt = now;
    } else for (const i of moving) i.item.verifiedQty = i.moving;
    if (damaged.size) await incident(t, ctx.user.id, p, gate._id, 'Items came back damaged', moving.filter((i) => damaged.has(i.id)).map((i) => `${i.moving} ${i.uom} ${i.description}`).join('; ') + (b.note ? `. ${b.note}` : ''));
    if (need === 'start') await startJourney(t, ctx, p, b.reading, b.photoId);
    if (need === 'end') await endJourney(t, ctx, p, b.reading, b.photoId);
    Object.assign(p, { movementCount: next.sequenceNo, lastMovementAt: now }, next.sequenceNo === 1 && { firstMovementAt: now, firstGateId: gate._id });
    if (p.visitor && b.badgeNo) p.visitor.badgeNo = b.badgeNo;
    if (p.visitor?.badgeNo && isReturn) p.visitor.badgeReturned = b.badgeReturned;
    await c.gate_verifications.updateOne({ _id: v._id }, { $set: { movementId } }, t.o);
    await audit(t, ctx, next.direction === 'IN' ? 'gate.entry' : 'gate.exit', 'gate_pass', p._id, { movementId, gateId: gate._id, method: v.method, verificationMethod: v.verificationMethod, items: b.items, ...(b.reading !== undefined && { reading: b.reading }) });

    if (!isReturn) await setStatus(t, p, p.returnRequired ? 'ACTIVE' : 'COMPLETED', ctx);
    else if (!awaitsCompletion(p) && moved.every((i) => i.moving === i.remaining)) await setStatus(t, p, 'COMPLETED', ctx);
    const info = { movement: next.direction === 'IN' ? 'Entry recorded' : 'Exit recorded', person: p.title, gate: gate.name, gateSi: gate.nameSi, at: now };
    await emit(t, 'GATE_MOVEMENT', holders(p), eventInfo(p, info));
    if (p.visitor && !isReturn) {
      const host = await c.users.findOne({ employeeId: p.visitor.hostEmployeeId, status: 'ACTIVE' }, { ...t.o, projection: { _id: 1 } });
      if (host) await emit(t, 'VISITOR_ARRIVED', [host._id], eventInfo(p, info));
    }
    await live(t, { topic: 'movements', departmentId: p.departmentId, gateId: gate._id, users: [p.requesterId] });
    return { movementId, direction: next.direction, status: p.status, occurredAt: now, distance: p.meter?.distance ?? null };
  }),
});

/** An incident opened by the system while an officer or manager records something. */
export async function incident(t: Tx, userId: number, p: Pass, gateId: number | null, title: string, description: string) {
  await t.add('security_incidents', { _id: await nextId('security_incidents'), title, description, severity: 'MEDIUM', gateId, passId: p._id, status: 'OPEN', reportedBy: userId, createdAt: new Date(), resolution: null, resolvedBy: null, resolvedAt: null });
  await emit(t, 'SECURITY_INCIDENT', (await usersWith(t, 'incident.manage')).map((u) => u._id), { title, severity: 'MEDIUM', link: '/incidents' });
  await live(t, { topic: 'incidents', users: [userId] });
}

route('GET /gate/lookup', {
  summary: 'Find the passes of one employee, vehicle, reference or visitor. Reads only and grants nothing.', perm: 'gate.record',
  query: z.object({ by: z.enum(LOOKUPS), q: z.string().trim().min(1, 'Enter a number').max(60), gateId: z.coerce.number().int() }),
  handler: async ({ query: q, user, requestId, ip }) => {
    await sharedLimit('lookup:' + user.id, 60, 60);
    if (!getSettings()['gate.allow_manual_lookup']) throw forbidden('Manual lookup is turned off. Scan the QR code.');
    const gate = await officerGate(db, user, q.gateId), value = q.q.replace(/\s+/g, ' '), key = vehicleKey(value);
    if (q.by === 'VISITOR_NAME' && value.length < 3) throw invalid('Enter at least 3 characters', [{ field: 'q', message: 'Enter at least 3 characters' }]);
    // Exact numbers only, so this is no directory. Names work for today's visitors, who have no number.
    const who = q.by === 'EMPLOYEE_NUMBER' ? { 'employee.employeeId': (await c.employees.findOne({ noKey: value.toUpperCase() }, { projection: { _id: 1 } }))?._id ?? -1 }
      : q.by === 'VEHICLE_NUMBER' ? { vehicleKey: key || '-' } : q.by === 'PASS_REFERENCE' ? { passNo: value.toUpperCase() } : { type: 'VISITOR', title: contains(value) };
    const current = { $or: [{ status: { $in: [...PENDING_STATUSES, 'ISSUED', 'ACTIVE', 'RECORDED'] } }, ...(q.by === 'VISITOR_NAME' ? [] : [{ status: { $nin: ['DRAFT'] }, updatedAt: { $gt: new Date(Date.now() - 86_400_000) } }])] };
    const passes = await c.gate_passes.find({ ...who, status: { $ne: 'DRAFT' }, ...(q.by === 'PASS_REFERENCE' ? {} : { $and: [current] }) }).sort({ startsAt: -1 }).limit(20).toArray();
    const [departments, gates] = await Promise.all([c.departments.find({ _id: { $in: passes.map((p) => p.departmentId) } }).toArray(), c.gates.find({ _id: { $in: passes.map((p) => p.gateId) } }).toArray()]);
    const out = await Promise.all(passes.map(async (p) => {
      const next = await decide(db, p as Pass, gate, user), name = (list: any[], id: number | null) => { const x = list.find((y) => y._id === id); return x ? (lang() === 'si' && x.nameSi) || x.name : null; };
      return { id: p._id, passNo: p.passNo, type: p.type, status: p.status, title: p.title, employeeNo: p.employee?.employeeNo ?? null, vehicleNo: p.vehicleNo ?? null, departmentName: name(departments, p.departmentId), gateName: name(gates, p.gateId),
        startsAt: p.startsAt, validFrom: p.validFrom, validUntil: p.validUntil, returnDueAt: p.returnDueAt, notificationOnly: workflowMode(p.type) === 'NOTIFICATION_ONLY',
        ...('refuse' in next ? { allowed: false, code: next.refuse[0], message: tr(next.refuse[1]) } : { allowed: true, direction: next.direction }) };
    }));
    await audit(db, { user, requestId, ip }, 'gate.lookup', 'gate', gate._id, { verificationMethod: q.by, found: out.length });
    // What can move now comes first. The officer always chooses the pass.
    return out.sort((a, b) => Number(b.allowed) - Number(a.allowed));
  },
});

/** Gates whose activity the user may watch; null means all. */
const watchable = (u: User) => (can(u, 'gate.monitor') ? null : u.gateIds);
route('GET /gate/monitor', {
  summary: 'Live gate state: who and what is outside or inside, overdue returns, recent movements', perm: ['gate.record', 'gate.monitor'],
  query: z.object({
    gateId: z.coerce.number().int().optional(), departmentId: z.coerce.number().int().optional(),
    type: z.enum(PASS_TYPES).optional(), ownership: z.enum(['COMPANY_VEHICLE', 'HIRED_VEHICLE']).optional(),
    /** OUT: went out first and is still outside. IN: came in first and is still inside. */
    side: z.enum(['OUT', 'IN']).optional(), overdue: z.enum(['1', 'true']).optional(),
    q: z.string().trim().max(60).default(''),
    page: z.coerce.number().int().min(1).max(10_000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
  }),
  handler: async ({ user, query }) => {
    const allowed = watchable(user);
    const gates = query.gateId ? (allowed && !allowed.includes(query.gateId) ? [] : [query.gateId]) : allowed;
    const atGate = gates ? { gateId: { $in: gates } } : {}, count = (field: string, value: unknown) => ({ $sum: { $cond: [{ $eq: ['$' + field, value] }, 1, 0] } });
    const now = new Date(), when = (...all: object[]) => ({ $sum: { $cond: [{ $and: all }, 1, 0] } }), eq = (f: string, v: unknown) => ({ $eq: ['$' + f, v] });
    const late = { $and: [eq('returnRequired', true), { $ne: [{ $ifNull: ['$returnDueAt', null] }, null] }, { $lt: ['$returnDueAt', now] }] };
    // The tiles count every active pass in the chosen gates and department, in the database. The list below is one page of it.
    const scope = { status: 'ACTIVE', ...(gates && { firstGateId: { $in: gates } }), ...(query.departmentId && { departmentId: query.departmentId }) };
    const key = query.q && vehicleKey(query.q), text = query.q && contains(query.q);
    const filter = and([scope, query.type && { type: query.type }, query.ownership && { 'details.ownership': query.ownership }, query.side && { firstDirection: query.side },
      query.overdue && { returnRequired: true, returnDueAt: { $ne: null, $lt: now } },
      text && { $or: [{ title: text }, { passNo: query.q.toUpperCase() }, { 'employee.employeeNo': text }, { 'visitor.company': text }, ...(key ? [{ vehicleKey: key }] : [])] }]);
    const skip = (query.page - 1) * query.pageSize;
    const [active, total, [counts], recent, [totals], approved, guardroom] = await Promise.all([
      c.gate_passes.aggregate([{ $match: filter }, { $set: { due: { $ifNull: ['$returnDueAt', new Date('9999-01-01')] } } }, { $sort: { due: 1, _id: 1 } }, { $skip: skip }, { $limit: query.pageSize },
        ...join('gates', 'firstGateId', 'gateName'), ...join('departments', 'departmentId', 'departmentName'),
        { $project: { passNo: 1, type: 1, status: 1, returnRequired: 1, firstDirection: 1, title: 1, employeeNo: '$employee.employeeNo', badgeNo: '$visitor.badgeNo', company: '$visitor.company', vehicleNo: 1, ownership: '$details.ownership', awaitsCompletion: { $and: [{ $eq: ['$type', 'VEHICLE'] }, { $ne: [{ $ifNull: ['$meter', null] }, null] }, { $ne: ['$details.trip', 'RETURNS'] }] }, departmentName: 1, returnDueAt: 1, since: '$firstMovementAt', gateName: 1 } }], { allowDiskUse: true }).toArray(),
      c.gate_passes.countDocuments(filter),
      c.gate_passes.aggregate([{ $match: scope }, { $group: { _id: null, all: { $sum: 1 },
        employeesOutside: when(eq('type', 'EMPLOYEE')), visitorsInside: when(eq('type', 'VISITOR')),
        companyVehiclesOut: when(eq('type', 'VEHICLE'), eq('details.ownership', 'COMPANY_VEHICLE')), hiredVehiclesOut: when(eq('type', 'VEHICLE'), eq('details.ownership', 'HIRED_VEHICLE')),
        returnableOpen: when(eq('type', 'RETURNABLE')), overdue: when(late) } }, { $unset: '_id' }]).toArray(),
      c.gate_movements.aggregate([{ $match: atGate }, { $sort: { occurredAt: -1 } }, { $limit: 30 }, ...join('gates', 'gateId', 'gateName'), ...join('gate_passes', 'passId', 'title', 'title'), ...join('users', 'officerId', 'officerName', 'displayName'),
        { $project: { direction: 1, occurredAt: 1, method: 1, verificationMethod: 1, gateName: 1, passId: 1, passNo: 1, type: 1, title: 1, officerName: 1 } }]).toArray(),
      c.gate_movements.aggregate([{ $match: { ...atGate, occurredAt: { $gte: day(today()) } } }, { $group: { _id: null, entries: count('direction', 'IN'), exits: count('direction', 'OUT'), mine: count('officerId', user.id), scrap: count('type', 'SCRAP_SELLING'), shipments: count('type', 'SHIPMENT') } }, { $unset: '_id' }]).toArray(),
      c.gate_passes.countDocuments({ status: 'ISSUED', ...(gates && { gateId: { $in: [null, ...gates] } }), ...(query.departmentId && { departmentId: query.departmentId }) }),
      c.gate_passes.countDocuments({ type: 'TEMPORARY_GUARDROOM', createdAt: { $gte: day(today()) }, ...atGate }),
    ]);
    return { active: active.map((p) => ({ ...row(p), overdue: isOverdue(p) })), meta: { page: query.page, pageSize: query.pageSize, total, at: now },
      counts: { all: 0, employeesOutside: 0, visitorsInside: 0, companyVehiclesOut: 0, hiredVehiclesOut: 0, returnableOpen: 0, overdue: 0, ...counts },
      recent: recent.map(row), today: { entries: 0, exits: 0, mine: 0, scrap: 0, shipments: 0, ...totals, guardroom }, approved };
  },
});

route('GET /gate/shift-summary', {
  summary: 'Movements and refusals recorded by me over a period', perm: 'gate.record',
  query: z.object({ hours: z.coerce.number().int().min(1).max(24).default(8) }),
  handler: async ({ user, query }) => {
    const since = { $gt: new Date(Date.now() - query.hours * 3600_000) };
    const [movements, refusals, incidents] = await Promise.all([
      c.gate_movements.aggregate([{ $match: { officerId: user.id, occurredAt: since } },
        { $group: { _id: { gateId: '$gateId', type: '$type' }, entries: { $sum: { $cond: [{ $eq: ['$direction', 'IN'] }, 1, 0] } }, exits: { $sum: { $cond: [{ $eq: ['$direction', 'OUT'] }, 1, 0] } } } },
        ...join('gates', '_id.gateId', 'gateName'), { $project: { _id: 0, gateName: 1, type: '$_id.type', entries: 1, exits: 1 } }, { $sort: { gateName: 1, type: 1 } }]).toArray(),
      c.audit_logs.aggregate([{ $match: { actorId: user.id, action: 'gate.verify_refused', createdAt: since } }, { $group: { _id: '$after.code', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $project: { _id: 0, code: '$_id', n: 1 } }]).toArray(),
      c.security_incidents.countDocuments({ reportedBy: user.id, createdAt: since }),
    ]);
    return { movements, refusals, incidents };
  },
});
