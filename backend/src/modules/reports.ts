import type { ReportInfo } from '../../../shared/api.ts';
import { z } from 'zod';
import { ALL_TYPES, PASS_STATUSES, PENDING_STATUSES, timeAway, vehicleKey, words } from '../../../shared/domain.ts';
import { c, db, type Name } from '../database/db.ts';
import { Page } from '../middleware/page.ts';
import { can, pageQuery, route } from '../middleware/route.ts';
import { limit } from '../middleware/rate-limit.ts';
import type { User } from '../middleware/session.ts';
import { audit } from '../services/audit.ts';
import { localTime, tablePdf } from '../services/pdf.ts';
import { getSettings } from '../services/settings.ts';
import { toCsv, toXlsx, type Cell } from '../services/spreadsheet.ts';
import { forbidden, invalid, notFound } from '../utils/errors.ts';
import { lang, localName, requestLanguage, tr } from '../utils/language.ts';
import { and, between, join, joinAll, type Join } from '../utils/query.ts';
import { overdue } from './passes.ts';

interface Filters { from?: string; to?: string; type?: string; departmentId?: number; gateId?: number; ownership?: string; vehicle?: string; status?: string }
/** "code" values are translated. `stored` is the database field a long list can be sorted by. */
type Col = [key: string, label: string, kind?: 'time' | 'number' | 'code' | '', stored?: string];
interface Report {
  title: string; perm?: string; columns: Col[]; chart?: string[]; filters: (keyof Filters)[]; from: Name; match: (f: Filters, u: User) => object; stages?: () => object[];
  /** Names added to long reports. */
  joins?: Join[];
  /** Grouped reports are short, so they can be sorted by any column. */
  short?: boolean;
  /** Column added up over the whole result. */
  total?: string; row?: (r: any) => any;
}
/** Everyone without pass.view.all is limited to their own departments. Movements carry the same fields as passes. */
const scope = (u: User, f: Filters) => and([!can(u, 'pass.view.all') && { departmentId: { $in: u.departmentIds } }, f.departmentId && { departmentId: f.departmentId }, f.type && { type: f.type }]);
const passes = (u: User, f: Filters, ...more: any[]) => and([{ status: { $ne: 'DRAFT' } }, scope(u, f), ...more]);
const count = (cond: object) => ({ $sum: { $cond: [cond, 1, 0] } });

const passReport = (title: string, where: () => object, date = 'submittedAt', filters: Report['filters'] = ['from', 'to', 'type', 'departmentId']): Report => ({
  title, filters, from: 'gate_passes', match: (f, u) => passes(u, f, between(date, f.from, f.to), f.status && { status: f.status }, where()),
  columns: [['passNo', 'Pass no.', '', 'passNo'], ['type', 'Type', 'code', 'type'], ['title', 'Person / party', '', 'title'], ['department', 'Department'], ['reason', 'Reason'], ['status', 'Status', 'code', 'status'], ['requester', 'Requested by'],
    ['startsAt', 'Expected', 'time', 'startsAt'], ['returnDueAt', 'Return due', 'time', 'returnDueAt'], ['note', 'Note']],
  joins: [['departments', 'departmentId', 'department'], ['pass_reasons', 'reasonId', 'reason'], ['users', 'requesterId', 'requester', 'displayName']], row: (p) => ({ ...p, note: p.closedReason }),
});
const journeyColumns: Col[] = [['passNo', 'Pass no.', '', 'passNo'], ['vehicleNo', 'Vehicle registration number', '', 'vehicleNo'], ['ownership', 'Vehicle Ownership Type', 'code', 'details.ownership'], ['driver', 'Driver name'], ['department', 'Department'], ['purpose', 'Journey purpose'], ['destination', 'Destination'],
  ['start', 'Start Meter Reading', 'number', 'meter.start'], ['end', 'End Meter Reading', 'number', 'meter.end'], ['distance', 'Total Distance Travelled', 'number', 'meter.distance'], ['startedAt', 'Journey start', 'time', 'meter.startAt'], ['endedAt', 'Journey completion', 'time', 'meter.endAt'], ['status', 'Status', 'code', 'status']];
const ofVehicle = (f: Filters) => and([{ type: 'VEHICLE' }, f.ownership && { 'details.ownership': f.ownership }, f.vehicle && { vehicleKey: vehicleKey(f.vehicle) }]);
/** Only journeys with both readings count towards a total. */
const complete = { 'meter.distance': { $type: 'number' } };
const journeys = (title: string, where: () => object = () => ({}), ownership?: string): Report => ({
  title, filters: ['from', 'to', 'departmentId', 'vehicle', ...(ownership ? [] : (['ownership'] as const))], from: 'gate_passes', columns: journeyColumns, total: 'distance',
  match: (f, u) => passes(u, f, ofVehicle({ ...f, ownership: ownership ?? f.ownership }), between('startsAt', f.from, f.to), where()),
  joins: [['departments', 'departmentId', 'department']], row: (p) => ({ ...p, ownership: p.details?.ownership, driver: p.details?.driverName, destination: p.details?.destination, start: p.meter?.start, end: p.meter?.end, distance: p.meter?.distance, startedAt: p.meter?.startAt, endedAt: p.meter?.endAt }),
});
const distanceBy = (title: string, label: string, key: object | string, more: object[] = []): Report => ({
  title, filters: ['from', 'to', 'departmentId', 'ownership', 'vehicle'], from: 'gate_passes', short: true, chart: ['group', 'companyKm', 'hiredKm'], total: 'totalKm', match: (f, u) => passes(u, f, ofVehicle(f), between('meter.endAt', f.from, f.to), complete),
  columns: [['group', label], ['journeys', 'Journeys', 'number'], ['companyKm', 'Company vehicles (km)', 'number'], ['hiredKm', 'Hired vehicles (km)', 'number'], ['totalKm', 'Total (km)', 'number']],
  stages: () => [{ $group: { _id: key, journeys: { $sum: 1 }, companyKm: km('COMPANY_VEHICLE'), hiredKm: km('HIRED_VEHICLE'), totalKm: { $sum: '$meter.distance' } } }, { $set: { group: '$_id', companyKm: { $round: ['$companyKm', 1] }, hiredKm: { $round: ['$hiredKm', 1] }, totalKm: { $round: ['$totalKm', 1] } } }, ...more],
});
const km = (o: string) => ({ $sum: { $cond: [{ $eq: ['$details.ownership', o] }, '$meter.distance', 0] } });
const period = (format: string) => ({ $dateToString: { date: '$meter.endAt', format, timezone: '+05:30' } });
/** One line per item. */
const goods = (title: string, type: string, columns: Col[], fields: object, date = 'startsAt', perm?: string): Report => ({
  title, perm, filters: ['from', 'to', 'departmentId', 'status'], from: 'gate_passes', short: true, match: (f, u) => passes(u, f, { type }, f.status && { status: f.status }, between(date, f.from, f.to)),
  columns: [['passNo', 'Pass no.'], ['startsAt', 'Expected', 'time'], ['status', 'Status', 'code'], ['department', 'Department'], ...columns, ['code', 'Code'], ['description', 'Description'], ['quantity', 'Quantity', 'number'], ['verified', 'Quantity at the gate', 'number'], ['uom', 'Unit'], ['leftAt', 'Left at', 'time']],
  stages: () => [{ $unwind: '$items' }, ...join('departments', 'departmentId', 'department'), { $project: { passNo: 1, startsAt: 1, status: 1, department: 1, code: '$items.code', description: '$items.description', quantity: '$items.quantity', verified: '$items.verifiedQty', uom: '$items.uom', leftAt: '$firstMovementAt', vehicleNo: 1, ...fields } }],
});
const movements = (title: string, type?: string): Report => ({
  title, filters: ['from', 'to', 'departmentId', 'gateId', ...(type ? [] : (['type'] as const))], from: 'gate_movements',
  match: (f, u) => and([scope(u, { ...f, type: type ?? f.type }), between('occurredAt', f.from, f.to), f.gateId && { gateId: f.gateId }]),
  columns: [['occurredAt', 'Time', 'time', 'occurredAt'], ['direction', 'Direction', 'code', 'direction'], ['gate', 'Gate'], ['passNo', 'Pass no.', '', 'passNo'], ['type', 'Type', 'code', 'type'], ['title', 'Person / party'], ['employeeNo', 'Employee no.'],
    ['department', 'Department'], ['items', 'Items'], ['officer', 'Officer'], ['method', 'Method', 'code', 'method']],
  joins: [['gates', 'gateId', 'gate'], ['departments', 'departmentId', 'department'], ['users', 'officerId', 'officer', 'displayName'],
    ['gate_passes', 'passId', 'title', 'title'], ['gate_passes', 'passId', 'employee', 'employee'], ['gate_passes', 'passId', 'passItems', 'items']],
  row: ({ employee, passItems, items, ...m }) => ({ ...m, employeeNo: employee?.employeeNo,
    items: items.map((x: any) => { const i = passItems?.find((y: any) => y.id === x.itemId); return `${x.quantity} ${i?.uom ?? ''} ${i?.description ?? ''}`; }).join('; ') }),
});

const REPORTS: Record<string, Report> = {
  movements: movements('All gate movements'),
  'employee-movements': movements('Employee movements', 'EMPLOYEE'),
  /** Counted from when the person really left, not from the planned time. Someone still outside is counted up to now. */
  'time-outside': {
    title: 'Employee time outside', filters: ['from', 'to', 'departmentId'], from: 'gate_passes', match: (f, u) => passes(u, { ...f, type: 'EMPLOYEE' }, { firstMovementAt: { $type: 'date' }, returnRequired: true }, between('firstMovementAt', f.from, f.to)),
    columns: [['leftAt', 'Left at', 'time', 'firstMovementAt'], ['passNo', 'Pass no.', '', 'passNo'], ['title', 'Person', '', 'title'], ['employeeNo', 'Employee no.', '', 'employee.employeeNo'], ['backAt', 'Came back at', 'time'], ['minutes', 'Time outside (min)', 'number'], ['department', 'Department'], ['reason', 'Reason'], ['startsAt', 'Expected', 'time', 'startsAt'], ['leftLate', 'Left late (min)', 'number'],
      ['returnDueAt', 'Return due', 'time', 'returnDueAt'], ['planned', 'Approved time (min)', 'number'], ['backLate', 'Back late (min)', 'number'], ['status', 'Status', 'code', 'status']],
    joins: [['departments', 'departmentId', 'department'], ['pass_reasons', 'reasonId', 'reason']],
    row: (p) => { const a = timeAway(p, Date.now())!; return { ...p, ...a, leftAt: p.firstMovementAt, backAt: a.backAt && p.lastMovementAt, employeeNo: p.employee?.employeeNo }; },
  },
  'visitor-movements': movements('Visitor movements', 'VISITOR'),
  'guardroom-records': { ...passReport('Temporary guardroom records', () => ({ type: 'TEMPORARY_GUARDROOM' }), 'createdAt', ['from', 'to', 'departmentId', 'status']),
    columns: [['passNo', 'Pass no.', '', 'passNo'], ['createdAt', 'Recorded', 'time', 'createdAt'], ['title', 'Person', '', 'title'], ['department', 'Department'], ['reason', 'Reason'], ['gate', 'Gate'], ['requester', 'Recorded by'], ['status', 'Status', 'code', 'status'], ['informed', 'People informed', 'number'], ['read', 'Acknowledged', 'number']],
    joins: [['departments', 'departmentId', 'department'], ['pass_reasons', 'reasonId', 'reason'], ['users', 'requesterId', 'requester', 'displayName'], ['gates', 'gateId', 'gate']], row: (p) => ({ ...p, informed: p.recipients.length, read: p.acknowledged.length }) },
  vehicles: journeys('Vehicle mileage'),
  'company-vehicles': journeys('Company vehicle movements', undefined, 'COMPANY_VEHICLE'),
  'hired-vehicles': journeys('Hired vehicle movements', undefined, 'HIRED_VEHICLE'),
  'distance-day': distanceBy('Distance per day', 'Day', period('%Y-%m-%d')),
  'distance-week': distanceBy('Distance per week', 'Week', period('%G-W%V')),
  'distance-month': distanceBy('Distance per month', 'Month', period('%Y-%m')),
  'distance-vehicle': distanceBy('Distance per vehicle', 'Vehicle', '$vehicleNo'),
  'distance-driver': distanceBy('Distance per driver', 'Driver name', '$details.driverName'),
  'distance-department': distanceBy('Distance per department', 'Department', '$departmentId', join('departments', '_id', 'group')),
  'journeys-active': journeys('Vehicle journeys in progress', () => ({ status: 'ACTIVE', 'meter.end': null, 'meter.start': { $type: 'number' } })),
  'journeys-overdue': journeys('Overdue vehicle returns', overdue),
  'journeys-incomplete': journeys('Journeys with missing meter readings', () => ({ $or: [{ oldMileage: true }, { 'meter.start': { $type: 'number' }, 'meter.end': null, status: { $ne: 'ACTIVE' } }] })),
  'meter-corrections': {
    title: 'Meter reading corrections', filters: ['from', 'to', 'departmentId', 'ownership', 'vehicle'], from: 'gate_passes', short: true, match: (f, u) => passes(u, f, ofVehicle(f), { 'meter.corrections': { $elemMatch: { at: { $exists: true }, ...between('at', f.from, f.to) } } }),
    columns: [['at', 'Time', 'time'], ['passNo', 'Pass no.'], ['vehicleNo', 'Vehicle registration number'], ['from', 'Original reading', 'number'], ['to', 'Corrected reading', 'number'], ['distance', 'New distance', 'number'], ['reason', 'Reason'], ['by', 'Corrected by']],
    stages: () => [{ $unwind: '$meter.corrections' }, ...join('users', 'meter.corrections.by', 'by', 'displayName'), { $project: { passNo: 1, vehicleNo: 1, by: 1, at: '$meter.corrections.at', from: '$meter.corrections.from', to: '$meter.corrections.to', distance: '$meter.corrections.distance', reason: '$meter.corrections.reason' } }],
  },
  'returnable-passes': goods('Returnable gate passes', 'RETURNABLE', [['party', 'Receiving person or company']], { party: '$details.party' }),
  'non-returnable': goods('Non-returnable gate passes', 'NON_RETURNABLE', [['party', 'Receiving person or company']], { party: '$details.party' }),
  scrap: { ...goods('Scrap selling', 'SCRAP_SELLING', [['category', 'Scrap category'], ['buyer', 'Buyer name'], ['rate', 'Selling rate', 'number'], ['value', 'Sale value', 'number']], { category: '$details.category', buyer: '$details.buyer', rate: '$items.rate', value: '$items.value' }, 'startsAt', 'scrap.finance'), total: 'value' },
  shipments: goods('Shipment dispatches', 'SHIPMENT', [['shipmentNo', 'Shipment number'], ['kind', 'Shipment type', 'code'], ['customer', 'Customer name'], ['destination', 'Destination'], ['vehicleNo', 'Vehicle registration number']], { shipmentNo: '$details.shipmentNo', kind: '$details.shipmentType', customer: '$details.customer', destination: '$details.destination' }),
  returnables: {
    title: 'Returnable items not yet returned', filters: ['from', 'to', 'type', 'departmentId'], from: 'gate_passes', short: true,
    match: (f, u) => passes(u, f, between('returnDueAt', f.from, f.to), { status: 'ACTIVE', 'items.0': { $exists: true } }),
    columns: [['passNo', 'Pass no.'], ['type', 'Type', 'code'], ['party', 'Destination / party'], ['code', 'Code'], ['description', 'Description'], ['quantity', 'Quantity', 'number'], ['returned', 'Returned', 'number'], ['outstanding', 'Outstanding', 'number'], ['uom', 'Unit'], ['returnDueAt', 'Return due', 'time'], ['department', 'Department']],
    stages: () => [{ $unwind: '$items' }, { $match: { $expr: { $lt: ['$items.returnedQty', '$items.quantity'] } } }, ...join('departments', 'departmentId', 'department'),
      { $project: { _id: 0, passNo: 1, type: 1, party: '$title', code: '$items.code', description: '$items.description', quantity: '$items.quantity', returned: '$items.returnedQty', outstanding: { $round: [{ $subtract: ['$items.quantity', '$items.returnedQty'] }, 3] }, uom: '$items.uom', returnDueAt: 1, department: 1 } }],
  },
  gates: {
    title: 'Movements by gate', filters: ['from', 'to', 'type', 'departmentId'], chart: ['gate', 'entries', 'exits'], from: 'gate_movements', short: true,
    match: (f, u) => and([scope(u, f), between('occurredAt', f.from, f.to)]),
    columns: [['gate', 'Gate'], ['entries', 'Entries', 'number'], ['exits', 'Exits', 'number'], ['totalMovements', 'Total', 'number']],
    stages: () => [{ $group: { _id: '$gateId', entries: count({ $eq: ['$direction', 'IN'] }), exits: count({ $eq: ['$direction', 'OUT'] }), totalMovements: { $sum: 1 } } }, ...join('gates', '_id', 'gate')],
  },
  departments: {
    title: 'Passes by department', filters: ['from', 'to', 'type'], chart: ['department', 'requests'], from: 'gate_passes', short: true, match: (f, u) => passes(u, f, between('submittedAt', f.from, f.to)),
    columns: [['department', 'Department'], ['requests', 'Requests', 'number'], ['approved', 'Approved', 'number'], ['rejected', 'Rejected', 'number'], ['expired', 'Expired', 'number']],
    stages: () => [{ $group: { _id: '$departmentId', requests: { $sum: 1 }, approved: count({ $ne: ['$issuedAt', null] }), rejected: count({ $eq: ['$status', 'REJECTED'] }), expired: count({ $eq: ['$status', 'EXPIRED'] }) } }, ...join('departments', '_id', 'department')],
  },
  'approval-times': {
    title: 'Approval processing time', filters: ['from', 'to', 'type', 'departmentId'], chart: ['step', 'averageMinutes'], from: 'gate_passes', short: true,
    match: (f, u) => passes(u, f, { approvals: { $elemMatch: { decidedAt: { $ne: null }, ...between('decidedAt', f.from, f.to) } } }),
    columns: [['step', 'Approval step'], ['approver', 'Approver'], ['decisions', 'Decisions', 'number'], ['averageMinutes', 'Average (min)', 'number'], ['longestMinutes', 'Longest (min)', 'number']],
    stages: () => [],
  },
  'approval-turnaround': {
    title: 'Approval turnaround', filters: ['from', 'to', 'type', 'departmentId'], chart: ['department', 'averageHours', 'longestHours'], from: 'gate_passes', short: true,
    match: (f, u) => passes(u, f, between('submittedAt', f.from, f.to), { submittedAt: { $ne: null }, 'approvals.decidedAt': { $type: 'date' }, status: { $nin: PENDING_STATUSES } }),
    columns: [['department', 'Department'], ['type', 'Type', 'code'], ['requests', 'Requests decided', 'number'], ['averageHours', 'Average (hours)', 'number'], ['longestHours', 'Longest (hours)', 'number'], ['lateSteps', 'Steps answered late', 'number'], ['sentBack', 'Sent back', 'number'], ['rejected', 'Rejected', 'number']],
    // From submitting to the last decision. A late step took longer than the hours set in the workflow.
    stages: () => [{ $set: { hours: { $divide: [{ $subtract: [{ $max: '$approvals.decidedAt' }, '$submittedAt'] }, 3600_000] }, late: { $size: { $filter: { input: '$approvals', as: 'a', cond: { $and: [
      { $ne: [{ $ifNull: ['$$a.decidedAt', null] }, null] }, { $ne: [{ $ifNull: ['$$a.activatedAt', null] }, null] }, { $gt: [{ $ifNull: ['$$a.escalateAfterHours', '$$a.remindAfterHours'] }, 0] },
      { $gt: [{ $subtract: ['$$a.decidedAt', '$$a.activatedAt'] }, { $multiply: [{ $ifNull: ['$$a.escalateAfterHours', '$$a.remindAfterHours'] }, 3600_000] }] }] } } } },
      back: { $size: { $filter: { input: '$approvals', as: 'a', cond: { $eq: ['$$a.status', 'SENT_BACK'] } } } } } }, { $match: { hours: { $gte: 0 } } },
    { $group: { _id: { d: '$departmentId', type: '$type' }, requests: { $sum: 1 }, avg: { $avg: '$hours' }, max: { $max: '$hours' }, lateSteps: { $sum: '$late' }, sentBack: { $sum: '$back' }, rejected: count({ $eq: ['$status', 'REJECTED'] }) } },
    ...join('departments', '_id.d', 'department'), { $set: { type: '$_id.type', averageHours: { $round: ['$avg', 1] }, longestHours: { $round: ['$max', 1] } } }],
  },
  approvals: {
    title: 'Approval history', filters: ['from', 'to', 'type', 'departmentId'], from: 'gate_passes', short: true, match: (f, u) => passes(u, f, { approvals: { $elemMatch: { decidedAt: { $ne: null }, ...between('decidedAt', f.from, f.to) } } }),
    columns: [['decidedAt', 'Time', 'time'], ['passNo', 'Pass no.'], ['type', 'Type', 'code'], ['step', 'Approval step'], ['approver', 'Approver'], ['result', 'Decision', 'code'], ['comment', 'Comment']],
    stages: () => [{ $unwind: '$approvals' }, { $match: { 'approvals.decidedAt': { $ne: null } } }, ...join('users', 'approvals.decidedBy', 'approver', 'displayName'), { $project: { passNo: 1, type: 1, approver: 1, step: localName('approvals.name'), result: '$approvals.status', comment: '$approvals.comment', decidedAt: '$approvals.decidedAt' } }],
  },
  deliveries: {
    title: 'Notification delivery', perm: 'system.health', filters: ['from', 'to'], from: 'notifications', match: (f) => and([between('createdAt', f.from, f.to)]),
    columns: [['createdAt', 'Time', 'time', 'createdAt'], ['user', 'User'], ['title', 'Notification', '', 'title'], ['readAt', 'Read', 'time', 'readAt'], ['delivery', 'Email', 'code', 'email.status'], ['sentAt', 'Email sent', 'time', 'email.sentAt']],
    joins: [['users', 'userId', 'user', 'displayName']], row: (n) => ({ ...n, delivery: n.email?.status, sentAt: n.email?.sentAt }),
  },
  pending: passReport('Pending approvals', () => ({ status: { $in: PENDING_STATUSES } })),
  rejected: passReport('Rejected requests', () => ({ status: 'REJECTED' })),
  expired: passReport('Expired passes', () => ({ status: 'EXPIRED' })),
  overdue: passReport('Overdue returns', overdue, 'returnDueAt'),
  incidents: {
    title: 'Security incidents', perm: 'incident.manage', filters: ['from', 'to', 'gateId'], from: 'security_incidents', match: (f) => and([between('createdAt', f.from, f.to), f.gateId && { gateId: f.gateId }]),
    columns: [['createdAt', 'Reported', 'time', 'createdAt'], ['severity', 'Severity', 'code', 'severity'], ['title', 'Title', '', 'title'], ['description', 'Description'], ['gate', 'Gate'], ['reporter', 'Reported by'], ['status', 'Status', 'code', 'status'], ['resolution', 'Resolution']],
    joins: [['gates', 'gateId', 'gate'], ['users', 'reportedBy', 'reporter', 'displayName']],
  },
  'incident-summary': {
    title: 'Security incidents by gate', perm: 'incident.manage', filters: ['from', 'to', 'gateId'], chart: ['gate', 'total', 'open'], from: 'security_incidents', short: true, match: (f) => and([between('createdAt', f.from, f.to), f.gateId && { gateId: f.gateId }]),
    columns: [['gate', 'Gate'], ['total', 'Total', 'number'], ['open', 'Open', 'number'], ['high', 'High', 'number'], ['medium', 'Medium', 'number'], ['low', 'Low', 'number'], ['averageHours', 'Average time to resolve (hours)', 'number'], ['latest', 'Latest', 'time']],
    stages: () => [{ $group: { _id: { $ifNull: ['$gateId', null] }, total: { $sum: 1 }, open: count({ $eq: ['$status', 'OPEN'] }), high: count({ $eq: ['$severity', 'HIGH'] }), medium: count({ $eq: ['$severity', 'MEDIUM'] }), low: count({ $eq: ['$severity', 'LOW'] }),
      avg: { $avg: { $cond: [{ $eq: ['$status', 'RESOLVED'] }, { $divide: [{ $subtract: ['$resolvedAt', '$createdAt'] }, 3600_000] }, null] } }, latest: { $max: '$createdAt' } } }, ...join('gates', '_id', 'gate'), { $set: { averageHours: { $round: ['$avg', 1] } } }],
    row: (r) => ({ ...r, gate: r.gate ?? tr('No gate') }),
  },
  audit: {
    title: 'Audit log', perm: 'audit.view', filters: ['from', 'to'], from: 'audit_logs', match: (f) => between('createdAt', f.from, f.to) || {},
    columns: [['createdAt', 'Time', 'time', 'createdAt'], ['actor', 'User'], ['action', 'Action', '', 'action'], ['entityType', 'Record type', '', 'entityType'], ['entityId', 'Record'], ['ip', 'Address'], ['requestId', 'Request ID']],
    joins: [['users', 'actorId', 'actor', 'displayName']],
  },
};
const allowed = (u: User, r: Report) => !r.perm || can(u, r.perm);
const minutes = { $divide: [{ $subtract: ['$a.decidedAt', '$a.activatedAt'] }, 60_000] };
const approvalStages = (f: Filters) => [{ $project: { a: '$approvals' } }, { $unwind: '$a' }, { $match: { 'a.decidedAt': { $ne: null }, ...between('a.decidedAt', f.from, f.to) } },
  { $group: { _id: { step: localName('a.name'), by: '$a.decidedBy' }, decisions: { $sum: 1 }, avg: { $avg: minutes }, max: { $max: minutes } } }, ...join('users', '_id.by', 'approver', 'displayName'),
  { $project: { _id: 0, step: '$_id.step', approver: 1, decisions: 1, averageMinutes: { $round: ['$avg', 1] }, longestMinutes: { $round: ['$max', 1] } } }];

async function run(key: string, r: Report, f: Filters, u: User, sort: string | undefined, dir: 1 | -1, skip: number, take: number) {
  const match = r.match(f, u), stages = key === 'approval-times' ? approvalStages(f) : r.stages?.() ?? [], sortable = r.columns.filter((x) => r.short || x[3]);
  const by = sortable.find(([k]) => k === sort) ?? sortable[0], order = { $sort: { [r.short ? by[0] : by[3]!]: dir, _id: dir } }, window = [{ $skip: skip }, { $limit: take }];
  const rows = await c[r.from].aggregate([{ $match: match }, ...(r.short ? [...stages, order, ...window] : [order, ...window, ...stages])], { allowDiskUse: true }).toArray();
  if (r.joins) await joinAll(rows, r.joins);
  const total = async () => {
    if (!skip && rows.length < take) return rows.length;
    return r.short ? ((await c[r.from].aggregate([{ $match: match }, ...stages, { $count: 'n' }]).toArray())[0]?.n ?? 0) : Object.keys(match).length ? c[r.from].countDocuments(match) : c[r.from].estimatedDocumentCount();
  };
  const sum = async () => {
    if (!r.total) return undefined;
    const field = r.short ? r.total : r.columns.find(([k]) => k === r.total)![3]!;
    return Math.round(((await c[r.from].aggregate([{ $match: match }, ...(r.short ? stages : []), { $group: { _id: null, n: { $sum: '$' + field } } }]).toArray())[0]?.n ?? 0) * 100) / 100;
  };
  return { total, sum, by: by[0], rows: rows.map((x) => { const y = r.row ? r.row(x) : x; return Object.fromEntries(r.columns.map(([k]) => [k, y[k] ?? null])); }) };
}

/** Where a report is found in the list. */
const group = (key: string) => /vehicle|distance|journey|meter/.test(key) ? 'Vehicles and distance' : /returnable|scrap|shipments/.test(key) ? 'Goods' : /^(audit|incidents|incident-summary|deliveries)$/.test(key) ? 'Security and system' : /movements|guardroom|gates|time-outside/.test(key) ? 'Movements' : 'Requests and approvals';
route('GET /reports', {
  summary: 'Reports available to me', perm: 'report.view',
  handler: ({ user }): ReportInfo[] => Object.entries(REPORTS).filter(([, r]) => allowed(user, r)).map(([key, r]) => ({ key, group: tr(group(key)), title: tr(r.title), filters: r.filters })),
});
const query = z.object({ ...pageQuery, from: z.iso.date().optional(), to: z.iso.date().optional(), type: z.enum(ALL_TYPES).optional(), departmentId: z.coerce.number().int().optional(), gateId: z.coerce.number().int().optional(),
  ownership: z.enum(['COMPANY_VEHICLE', 'HIRED_VEHICLE']).optional(), vehicle: z.string().trim().max(30).optional(), status: z.enum(PASS_STATUSES).optional(),
  sort: z.string().max(40).optional(), dir: z.enum(['asc', 'desc']).default('desc'), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'), language: z.enum(['en', 'si', 'both']).optional() });
const LIMIT = { csv: 50_000, xlsx: 50_000, pdf: 2_000 };

route('GET /reports/:key', {
  summary: 'Run a report as JSON, CSV, XLSX or PDF', perm: 'report.view', query,
  handler: async ({ req, res, user, query: q, requestId, ip }) => {
    const key = String(req.params.key), r = Object.hasOwn(REPORTS, key) && REPORTS[key], dir = q.dir === 'asc' ? 1 : -1;
    if (!r) throw notFound('Report');
    if (!allowed(user, r)) throw forbidden();
    if (q.format === 'json') {
      const { rows, total, sum, by } = await run(key, r, q, user, q.sort, dir, (q.page - 1) * q.pageSize, q.pageSize);
      return new Page(rows, { page: q.page, pageSize: q.pageSize, total: await total(), sum: r.total && { label: tr(r.columns.find(([k]) => k === r.total)![1]), value: await sum() }, title: tr(r.title), chart: r.chart, sort: by,
        columns: r.columns.map(([k, label, kind, stored]) => ({ key: k, sort: r.short || stored ? k : undefined, label: tr(label), kind: kind || undefined })) });
    }
    if (!can(user, 'report.export')) throw forbidden();
    limit('export:' + user.id, 30, 300);
    const format = q.format, max = LIMIT[format], fixed = getSettings()['language.report'], want = q.language ?? (fixed === 'user' ? lang() : fixed);
    const file = await requestLanguage.run({ lang: want === 'si' ? 'si' : 'en' }, async () => {
      const { rows, sum } = await run(key, r, q, user, q.sort, dir, 0, max + 1);
      if (rows.length > max) throw invalid('This export has more than {max} rows. Choose a shorter period.', undefined, { max: max.toLocaleString('en') });
      await audit(db, { user, requestId, ip }, 'report.export', 'report', key, { format, rows: rows.length, from: q.from, to: q.to });
      const total = await sum(), name = (s: string) => (want === 'both' && tr(s, {}, 'si') !== s ? `${s} / ${tr(s, {}, 'si')}` : tr(s)), head = r.columns.map((x) => name(x[1])), title = name(r.title);
      const data: Cell[][] = rows.map((x) => r.columns.map(([k, , kind]) => (kind === 'time' ? localTime(x[k]) : kind === 'code' && x[k] ? tr(words(x[k])) : x[k])));
      if (r.total && rows.length) data.push(r.columns.map(([k], i) => (k === r.total ? total ?? null : i ? null : name('Total'))));
      return format === 'csv' ? toCsv(head, data) : format === 'xlsx' ? toXlsx(title, head, data) : tablePdf(title, [q.from, q.to].filter(Boolean).join(' – ') || tr('All dates'), head, data);
    });
    const mime = { csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' }[format];
    res.set({ 'Content-Type': mime, 'Content-Disposition': `attachment; filename="gpms-${key}.${format}"`, 'Cache-Control': 'no-store' }).send(file);
  },
});

route('GET /employees/export', {
  summary: 'Export employee records', perm: 'employee.manage', query: z.object({ format: z.enum(['csv', 'xlsx']).default('xlsx') }),
  handler: async ({ res, user, query: q, requestId, ip }) => {
    const rows = await c.employees.find().sort({ noKey: 1 }).toArray();
    await joinAll(rows, [['departments', 'departmentId', 'code', 'code']]);
    await audit(db, { user, requestId, ip }, 'employee.export', 'employee', null, { rows: rows.length });
    const head = ['employee_no', 'full_name', 'department_code', 'designation', 'email', 'phone', 'status']; // import column names, the same in every language
    const data: Cell[][] = rows.map((e) => [e.employeeNo, e.fullName, e.code, e.designation, e.email, e.phone, e.status]);
    res.set({ 'Content-Disposition': `attachment; filename="gpms-employees.${q.format}"`, 'Content-Type': q.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      .send(q.format === 'csv' ? toCsv(head, data) : toXlsx('Employees', head, data));
  },
});
