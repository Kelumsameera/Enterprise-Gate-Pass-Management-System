// Temporary guardroom records. They inform people and are never approved, so nothing here touches approvals or QR codes.
import { z } from 'zod';
import { opposite, vehicleKey, type Direction } from '../../../shared/domain.ts';
import { FIELDS } from '../../../shared/fields.ts';
import { c, db, nextId, tx, type Tx } from '../database/db.ts';
import { route } from '../middleware/route.ts';
import { idName, usersWith } from '../services/access.ts';
import { audit } from '../services/audit.ts';
import { emit, live } from '../services/events.ts';
import { getSettings } from '../services/settings.ts';
import { conflict, forbidden, invalid, notFound } from '../utils/errors.ts';
import { mustExist } from '../utils/query.ts';
import { missing, newNumber } from '../modules/passes.ts';
import { eventInfo, lockPass, requiresModule, setStatus, type Pass } from './lifecycle.ts';
import { officerGate } from './movements.ts';

const perm = 'pass.create.temporary_guardroom', TYPE = 'TEMPORARY_GUARDROOM' as const;
const id = z.number({ error: 'Required' }).int().positive();

/** Officers of the company who may be informed. */
async function candidates(t: Tx) {
  const found: any[] = [];
  for (const p of ['approval.decide', 'employee.manage', 'incident.manage']) found.push(...(await usersWith(t, p))); // one by one: a transaction cannot start with parallel reads
  return [...new Map(found.map((u) => [u._id, u])).values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}
/** Everyone the company's rules name. Without a rule: the department's manager and HR. */
async function required(t: Tx, w: { departmentId: number; gateId: number; reasonId: number }) {
  const people = await candidates(t), hr = await c.roles.findOne({ key: 'HR_ADMIN' }, { ...t.o, projection: { _id: 1 } });
  const rules = getSettings()['guardroom.rules'].filter((r) => (!r.departmentId || r.departmentId === w.departmentId) && (!r.gateId || r.gateId === w.gateId) && (!r.reasonId || r.reasonId === w.reasonId));
  const all = new Map((await c.departments.find({}, { ...t.o, projection: { parentId: 1, supervisors: 1 } }).toArray()).map((d) => [d._id, d]));
  const head = (level: string) => {
    for (let d = all.get(w.departmentId), n = 0; d && n < 50; d = all.get(d.parentId), n++) { const u = people.find((p) => p.employeeId && p.employeeId === d.supervisors?.[level]); if (u) return [u._id]; }
    return [];
  };
  const used: typeof rules = rules.length ? rules : [{ executive: false, manager: true, roleIds: hr ? [hr._id] : [], userIds: [] }];
  return [...new Set(used.flatMap((r) => [...(r.executive ? head('EXECUTIVE') : []), ...(r.manager ? head('MANAGER') : []), ...people.filter((p) => r.userIds.includes(p._id) || p.roleIds.some((x: number) => r.roleIds.includes(x))).map((p) => p._id)]))];
}
route('GET /guardroom/recipients', {
  summary: 'Who is informed of a guardroom record, and who can be added', perm, query: z.object({ departmentId: z.coerce.number().int(), gateId: z.coerce.number().int(), reasonId: z.coerce.number().int().default(0) }),
  handler: async ({ query }) => ({ required: await required(db, query), people: (await candidates(db)).map(idName) }),
});

const str = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
route('POST /guardroom', {
  summary: 'Record a temporary guardroom entry and inform the responsible people. No approval is involved.', perm,
  body: z.object({ gateId: id, departmentId: id, reasonId: id, person: z.string().trim().min(1, 'Required').max(150), employeeNo: str(30), company: str(150), direction: z.enum(['IN', 'OUT'], { error: 'Required' }), vehicleNo: str(30), itemsNote: str(300), remarks: str(500),
    returnDueAt: z.coerce.date().nullish(), recipientIds: z.array(id).max(30).default([]) }),
  handler: ({ body: b, ...ctx }) => tx(async (t) => {
    requiresModule(TYPE);
    const gate = await officerGate(t, ctx.user, b.gateId), reason = await c.pass_reasons.findOne({ _id: b.reasonId, passType: TYPE, isActive: true }, t.o);
    if (!reason) throw invalid('Choose a reason.', [{ field: 'reasonId', message: 'Choose a reason' }]);
    const problems = missing(TYPE, b);
    if (problems.length) throw invalid('Some fields need attention.', problems);
    if (b.returnDueAt && b.returnDueAt <= new Date()) throw invalid('The return must be later than now.', [{ field: 'returnDueAt', message: 'Must be later than now' }]);
    await mustExist(t, { departments: [b.departmentId] });
    const employee = b.employeeNo ? await c.employees.findOne({ noKey: b.employeeNo.toUpperCase() }, t.o) : null;
    if (b.employeeNo && !employee) throw invalid('No employee has this number.', [{ field: 'employeeNo', message: 'Not found' }]);
    if (employee && employee._id === ctx.user.employeeId) throw forbidden('This is your own movement. Another officer must record it.');
    const allowed = new Set((await candidates(t)).map((u) => u._id));
    const recipients = [...new Set([...(await required(t, b)), ...b.recipientIds.filter((x) => allowed.has(x))])].filter((x) => x !== ctx.user.id);
    if (!recipients.length) throw invalid('Choose at least one person to inform.', [{ field: 'recipientIds', message: 'Required' }]);
    const _id = await nextId('gate_passes'), now = new Date(), passNo = await newNumber(TYPE), department = await c.departments.findOne({ _id: b.departmentId }, t.o);
    const details = Object.fromEntries(FIELDS[TYPE].filter((f) => f.key !== 'vehicleNo' && (b as any)[f.key]).map((f) => [f.key, (b as any)[f.key]]));
    const doc = { _id, passNo, type: TYPE, status: 'RECORDED', requesterId: ctx.user.id, departmentId: b.departmentId, reasonId: b.reasonId, purpose: b.remarks ?? reason.name, gateId: b.gateId, title: b.person, firstDirection: b.direction,
      returnRequired: !!b.returnDueAt, startsAt: now, returnDueAt: b.returnDueAt ?? null, details, recordedEmployeeId: employee?._id ?? null, vehicleNo: b.vehicleNo, vehicleKey: b.vehicleNo && vehicleKey(b.vehicleNo), recipients, acknowledged: [], items: [], approvals: [], qr: [],
      history: [{ from: null, to: 'RECORDED', at: now, actorId: ctx.user.id, note: null }], validFrom: now, validUntil: new Date(now.getTime() + getSettings()['pass.late_minutes.temporary_guardroom'] * 60_000), submittedAt: now, issuedAt: null, completedAt: null, closedReason: null,
      overdueNotifiedAt: null, dueSoonNotifiedAt: null, movementCount: 0, firstMovementAt: null, lastMovementAt: null, firstGateId: null, createdAt: now, updatedAt: now };
    await t.add('gate_passes', doc);
    await emit(t, 'GUARDROOM_RECORD', recipients, { ...eventInfo(doc as any), person: b.person, department: department.name, departmentSi: department.nameSi, reason: reason.name, reasonSi: reason.nameSi, officer: ctx.user.displayName, at: now });
    await audit(t, ctx, 'guardroom.record', 'gate_pass', _id, { ...b, recipients });
    await live(t, { topic: 'passes', departmentId: b.departmentId, gateId: gate._id, users: recipients });
    return { id: _id, passNo };
  }),
});

async function open(t: Tx, passId: number, gates?: number[]): Promise<Pass> {
  const p = await lockPass(t, passId);
  if (p.type !== TYPE || (gates && !gates.includes(p.gateId!))) throw notFound('Guardroom record');
  return p;
}
route('POST /passes/:id/guardroom-movement', {
  summary: 'Record when the person of a guardroom record actually passed the gate', perm,
  body: z.object({ procedureFollowed: z.literal(true, { error: 'Confirm that the approved guardroom procedure was followed' }), note: z.string().trim().max(300).default('') }),
  handler: ({ id, body, ...ctx }) => tx(async (t) => {
    const p = await open(t, id(), ctx.user.gateIds), gate = await officerGate(t, ctx.user, p.gateId!);
    if (!getSettings()['guardroom.procedure']) throw forbidden('Movements on guardroom records are off until an administrator enters the approved guardroom procedure in the settings.');
    if (p.status !== 'RECORDED' && p.status !== 'ACTIVE') throw conflict('This record is closed.');
    if (ctx.user.employeeId && p.recordedEmployeeId === ctx.user.employeeId) throw forbidden('This is your own movement. Another officer must record it.');
    const direction: Direction = p.status === 'RECORDED' ? p.firstDirection : opposite(p.firstDirection), now = new Date(), movementId = await nextId('gate_movements', 20);
    await t.add('gate_movements', { _id: movementId, passId: p._id, passNo: p.passNo, type: TYPE, departmentId: p.departmentId, sequenceNo: p.movementCount + 1, gateId: gate._id, direction, officerId: ctx.user.id, method: 'MANUAL', verificationMethod: 'GUARDROOM_RECORD', note: body.note || null, occurredAt: now, items: [] });
    Object.assign(p, { movementCount: p.movementCount + 1, lastMovementAt: now }, !p.movementCount && { firstMovementAt: now, firstGateId: gate._id });
    await setStatus(t, p, p.status === 'RECORDED' && p.returnRequired ? 'ACTIVE' : 'COMPLETED', ctx);
    await audit(t, ctx, 'guardroom.movement', 'gate_pass', p._id, { direction, procedure: getSettings()['guardroom.procedure'] });
    await live(t, { topic: 'movements', departmentId: p.departmentId, gateId: gate._id, users: p.recipients });
    return { movementId, direction, status: p.status };
  }),
});
route('POST /passes/:id/acknowledge', {
  summary: 'Confirm that I have read a guardroom record. This is not an approval.',
  handler: ({ id, ...ctx }) => tx(async (t) => {
    const p = await open(t, id());
    if (!p.recipients!.includes(ctx.user.id)) throw notFound('Guardroom record');
    if (p.acknowledged!.some((a) => a.userId === ctx.user.id)) return;
    p.acknowledged!.push({ userId: ctx.user.id, at: new Date() });
    await audit(t, ctx, 'guardroom.acknowledged', 'gate_pass', p._id);
  }),
});
route('POST /passes/:id/guardroom-correction', {
  summary: 'Correct the remarks of a guardroom record. The earlier text stays in the history.', perm,
  body: z.object({ remarks: z.string().trim().min(1, 'Required').max(500), reason: z.string().trim().min(5, 'Give the reason').max(300) }),
  handler: ({ id, body, ...ctx }) => tx(async (t) => {
    const p = await open(t, id(), ctx.user.gateIds), before = p.details.remarks ?? null;
    p.details.remarks = body.remarks;
    p.history.push({ from: p.status, to: p.status, at: new Date(), actorId: ctx.user.id, note: body.reason });
    await audit(t, ctx, 'guardroom.corrected', 'gate_pass', p._id, body, { remarks: before });
  }),
});
