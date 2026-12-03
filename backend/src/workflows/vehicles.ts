// Vehicle journeys: odometer readings, the distance calculated from them, and the vehicle list.
// The journey starts when the vehicle leaves the factory. It ends when the vehicle comes back, or when an authorised person completes it.
import { z } from 'zod';
import { config } from '../config/config.ts';
import { distance, vehicleKey, type Direction } from '../../../shared/domain.ts';
import { c, nextId, row, tx, type Tx } from '../database/db.ts';
import { can, pageQuery, route, type Ctx } from '../middleware/route.ts';
import type { User } from '../middleware/session.ts';
import { audit } from '../services/audit.ts';
import { emit, live } from '../services/events.ts';
import { getSettings } from '../services/settings.ts';
import { conflict, forbidden, invalid, notFound } from '../utils/errors.ts';
import { and, contains, join, list, mustExist } from '../utils/query.ts';
import { eventInfo, holders, lockPass, setStatus, type Pass } from './lifecycle.ts';

export const reading = z.number({ error: 'Enter the meter reading' }).min(0, 'A meter reading cannot be negative').max(9_999_999).multipleOf(0.1, 'Use at most one decimal');
const reason = z.string().trim().min(5, 'Give the reason').max(500);

/** The reading this movement needs. Passes from before meter readings existed need none. */
export const readingFor = (p: Pass, direction: Direction): 'start' | 'end' | null =>
  p.type !== 'VEHICLE' || !p.details?.trip ? null : direction === 'OUT' ? 'start' : p.meter ? 'end' : null;
/** The vehicle left and will not come back through a gate. */
export const awaitsCompletion = (p: Pass) => p.type === 'VEHICLE' && p.status === 'ACTIVE' && !!p.meter && p.meter.end === null && p.details.trip !== 'RETURNS';

type Actor = Pick<Ctx, 'user' | 'requestId' | 'ip'>;
const photo = async (t: Tx, p: Pass, id: number | null | undefined) => {
  if (!id && getSettings()['vehicle.require_meter_photo']) throw invalid('Add a photo of the odometer.', [{ field: 'photo', message: 'Required' }]);
  if (id && !(await c.attachments.findOne({ _id: id, passId: p._id, meter: true }, t.o))) throw invalid('Add a photo of the odometer.');
  return id ?? null;
};

export async function startJourney(t: Tx, ctx: Actor, p: Pass, value: number | undefined, photoId?: number | null) {
  if (value === undefined) throw invalid('Enter the start meter reading.', [{ field: 'reading', message: 'Required' }]);
  if (p.meter) throw conflict('The start meter reading is already recorded.');
  // Writing to the vehicle's own record makes two simultaneous journeys of one vehicle conflict.
  const now = new Date(), key = p.vehicleKey!, v = await c.vehicles.findOne({ key }, t.o);
  if (v && !v.isActive) throw conflict('This vehicle is not active in the vehicle list.');
  if (v?.onPassId && v.onPassId !== p._id) {
    const other = await c.gate_passes.findOne({ _id: v.onPassId, status: 'ACTIVE', 'meter.end': null }, t.o);
    if (other) throw conflict('This vehicle is still on another journey: {passNo}.', 'VEHICLE_BUSY', { passNo: other.passNo });
  }
  if (v?.lastReading != null && value < v.lastReading) throw invalid('This is lower than the last recorded reading, {last} km. Check it again. If the odometer was replaced, an authorised person must record a reset first.', [{ field: 'reading', message: 'Too low' }], { last: v.lastReading });
  if (v) await c.vehicles.updateOne({ _id: v._id }, { $set: { onPassId: p._id, lastReading: value, lastReadingAt: now } }, t.o);
  else await c.vehicles.insertOne({ _id: await nextId('vehicles'), key, registrationNo: p.vehicleNo, ownership: p.details.ownership, vehicleType: p.details.vehicleType, departmentId: p.departmentId, assetRef: p.details.assetRef ?? null,
    provider: p.details.hiringCompany ?? null, isActive: true, onPassId: p._id, lastReading: value, lastReadingAt: now, createdAt: now }, t.o);
  p.meter = { unit: 'km', start: value, startAt: now, startBy: ctx.user.id, startPhotoId: await photo(t, p, photoId), end: null, endAt: null, endBy: null, endPhotoId: null, distance: null, reset: null, corrections: [] };
  await audit(t, ctx, 'vehicle.journey_start', 'gate_pass', p._id, { reading: value });
}
export async function endJourney(t: Tx, ctx: Actor, p: Pass, value: number | undefined, photoId?: number | null) {
  const m = p.meter;
  if (!m) throw conflict('This journey has not started.');
  if (m.end !== null) throw conflict('This journey is already completed.');
  if (value === undefined) throw invalid('Enter the end meter reading.', [{ field: 'reading', message: 'Required' }]);
  const lowest = m.reset ? m.reset.after : m.start;
  if (value < lowest) throw invalid('The end reading cannot be lower than {lowest} km. If the odometer was replaced on the way, an authorised person must record a reset first.', [{ field: 'reading', message: 'Too low' }], { lowest });
  Object.assign(m, { end: value, endAt: new Date(), endBy: ctx.user.id, endPhotoId: await photo(t, p, photoId), distance: distance({ start: m.start, end: value, reset: m.reset }) });
  await c.vehicles.updateOne({ key: p.vehicleKey }, { $set: { onPassId: null, lastPassId: p._id, lastReading: value, lastReadingAt: m.endAt } }, t.o);
  await audit(t, ctx, 'vehicle.journey_end', 'gate_pass', p._id, { reading: value, distance: m.distance });
}

const seen = (u: User, p: Pass) => can(u, 'pass.view.all') || u.departmentIds.includes(p.departmentId);
/** Officers do this at the gate only, so not on the public server. */
export const mayComplete = (u: User, p: any) => awaitsCompletion(p) && ((config.gateMovements && can(u, 'gate.record') && u.gateIds.length > 0 && (!p.gateId || u.gateIds.includes(p.gateId))) || (can(u, 'vehicle.correct') && seen(u, p)));
export const mayCorrect = (u: User, p: any) => can(u, 'vehicle.correct') && !!p.meter && seen(u, p) && p.requesterId !== u.id;

route('POST /passes/:id/journey-end', {
  summary: 'Complete the journey of a vehicle that does not come back, with its verified final reading',
  body: z.object({ reading, photoId: z.number().int().nullish(), note: z.string().trim().min(5, 'Say how the reading was verified').max(300) }),
  handler: ({ id, body, ...ctx }) => tx(async (t) => {
    const p = await lockPass(t, id());
    if (!mayComplete(ctx.user, p)) throw p.meter?.end != null ? conflict('This journey is already completed.') : notFound('Open journey');
    await endJourney(t, ctx, p, body.reading, body.photoId);
    await setStatus(t, p, 'COMPLETED', ctx, body.note);
    await emit(t, 'GATE_MOVEMENT', holders(p), eventInfo(p, { movement: 'Journey completed', person: p.title, at: new Date(), gate: '' }));
    return { distance: p.meter!.distance };
  }),
});
async function correctable(t: Tx, ctx: Actor, id: number) {
  const p = await lockPass(t, id);
  if (!mayCorrect(ctx.user, p)) throw notFound('Journey');
  return { p, m: p.meter! };
}
route('POST /passes/:id/meter-correction', {
  summary: 'Correct a recorded meter reading. The original value and the reason are kept.', perm: 'vehicle.correct',
  body: z.object({ which: z.enum(['start', 'end']), reading, reason }),
  handler: ({ id, body: b, ...ctx }) => tx(async (t) => {
    const { p, m } = await correctable(t, ctx, id()), from = m[b.which];
    if (from === null) throw conflict('That reading has not been recorded yet.');
    if (from === b.reading) throw invalid('The new reading is the same.');
    const next = { start: m.start, end: m.end, [b.which]: b.reading } as { start: number; end: number | null };
    if (m.reset ? next.start > m.reset.before || (next.end !== null && next.end < m.reset.after) : next.end !== null && next.end < next.start) throw invalid('The end reading cannot be lower than the start reading.', [{ field: 'reading', message: 'Too low' }]);
    const before = m.distance;
    Object.assign(m, next, { distance: next.end === null ? null : distance({ start: next.start, end: next.end, reset: m.reset }) });
    m.corrections.push({ which: b.which, from, to: b.reading, reason: b.reason, by: ctx.user.id, at: new Date(), distanceBefore: before, distance: m.distance });
    await c.vehicles.updateOne({ key: p.vehicleKey, ...(m.end === null ? { onPassId: p._id } : { lastPassId: p._id, onPassId: null }) }, { $set: { lastReading: m.end ?? m.start } }, t.o);
    await audit(t, ctx, 'vehicle.meter_corrected', 'gate_pass', p._id, { which: b.which, reading: b.reading, distance: m.distance, reason: b.reason }, { reading: from, distance: before });
    return { distance: m.distance };
  }),
});
route('POST /passes/:id/odometer-reset', {
  summary: 'Record that the odometer was replaced or rolled over during this journey', perm: 'vehicle.correct', body: z.object({ before: reading, after: reading, reason }),
  handler: ({ id, body: b, ...ctx }) => tx(async (t) => {
    const { p, m } = await correctable(t, ctx, id());
    if (m.reset || m.end !== null) throw conflict('This is only possible once, before the journey ends.');
    if (b.before < m.start) throw invalid('The last reading of the old odometer cannot be lower than the start reading.', [{ field: 'before', message: 'Too low' }]);
    m.reset = { ...b, by: ctx.user.id, at: new Date() };
    await audit(t, ctx, 'vehicle.odometer_reset', 'gate_pass', p._id, b);
  }),
});

// --- Vehicle list ------------------------------------------------------------
route('GET /vehicles/lookup', {
  summary: 'Find active vehicles for a request', query: z.object({ q: z.string().trim().max(30).default('') }),
  handler: async ({ query: q }) => (await c.vehicles.find({ isActive: true, ...(q.q && { key: contains(vehicleKey(q.q)) }) }, { projection: { registrationNo: 1, ownership: 1, vehicleType: 1, assetRef: 1, provider: 1 } }).sort({ registrationNo: 1 }).limit(15).toArray()).map(row),
});
route('GET /vehicles', {
  summary: 'Vehicle list with the last reading and current journey', perm: ['vehicle.manage', 'vehicle.correct', 'pass.view.all'],
  query: z.object({ ...pageQuery, ownership: z.enum(['COMPANY_VEHICLE', 'HIRED_VEHICLE']).optional() }),
  handler: ({ query: q }) => list('vehicles', and([q.q && { key: contains(vehicleKey(q.q)) }, q.ownership && { ownership: q.ownership }]), { registrationNo: 1, _id: 1 }, q, [...join('departments', 'departmentId', 'departmentName'), ...join('gate_passes', 'onPassId', 'onPassNo', 'passNo')]),
});
const text = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const vehicleBody = z.object({
  registrationNo: z.string().trim().min(2, 'Required').max(30), ownership: z.enum(['COMPANY_VEHICLE', 'HIRED_VEHICLE'], { error: 'Choose company or hired vehicle' }), vehicleType: z.string().trim().min(1, 'Required').max(60),
  departmentId: z.number().int().nullish().transform((v) => v ?? null), assetRef: text(60), provider: text(150), isActive: z.boolean().default(true),
});
const checked = async (t: Tx, b: z.infer<typeof vehicleBody>) => {
  await mustExist(t, { departments: [b.departmentId] });
  return { ...b, key: vehicleKey(b.registrationNo), updatedAt: new Date() };
};
route('POST /vehicles', {
  summary: 'Add a vehicle', perm: 'vehicle.manage', body: vehicleBody.extend({ lastReading: reading.nullish() }),
  handler: ({ body: { lastReading, ...b }, ...ctx }) => tx(async (t) => {
    const id = await nextId('vehicles');
    await c.vehicles.insertOne({ _id: id, ...(await checked(t, b)), lastReading: lastReading ?? null, lastReadingAt: null, onPassId: null, createdAt: new Date() }, t.o);
    await audit(t, ctx, 'vehicle.create', 'vehicle', id, b);
    return { id };
  }),
});
route('PUT /vehicles/:id', {
  summary: 'Update a vehicle', perm: 'vehicle.manage', body: vehicleBody,
  handler: ({ body: b, id, ...ctx }) => tx(async (t) => {
    const before = await c.vehicles.findOneAndUpdate({ _id: id() }, { $set: await checked(t, b) }, t.o);
    if (!before) throw notFound('Vehicle');
    await audit(t, ctx, 'vehicle.update', 'vehicle', id(), b, before);
  }),
});
route('POST /vehicles/:id/odometer-reset', {
  summary: 'Record a replaced odometer between journeys', perm: 'vehicle.correct', body: z.object({ reading, reason }),
  handler: ({ body: b, id, ...ctx }) => tx(async (t) => {
    const v = await c.vehicles.findOne({ _id: id() }, t.o);
    if (!v) throw notFound('Vehicle');
    if (v.onPassId && (await c.gate_passes.findOne({ _id: v.onPassId, status: 'ACTIVE' }, t.o))) throw forbidden('This vehicle is on a journey. Record the reset on its gate pass.');
    await c.vehicles.updateOne({ _id: v._id }, { $set: { lastReading: b.reading, lastReadingAt: new Date(), onPassId: null } }, t.o);
    await audit(t, ctx, 'vehicle.odometer_reset', 'vehicle', v._id, b, { reading: v.lastReading });
    await live(t, { topic: 'passes', users: [ctx.user.id] });
  }),
});
