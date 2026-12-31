// Creates collections, rules, indexes and reference data. Safe to run again: it never overwrites or removes records.
// Usage: npm run migrate
import type { IndexDescription } from 'mongodb';
import { ALL_TYPES, APPROVAL_TYPES, PASS_STATUSES, vehicleKey, words } from '../../../shared/domain.ts';
import { COLLECTIONS, c, client, database, nextId, tx, type Name } from './db.ts';
import { GM_TYPES, PERMISSIONS, READY_WORKFLOWS, REASONS, RETENTION, ROLES, SETTINGS, STEP_NAMES, TEMPLATES } from './reference.ts';

const way = { enum: ['IN', 'OUT'] }, str = { bsonType: 'string' }, date = { bsonType: 'date' }, num = { bsonType: ['int', 'long', 'double'] };
/** Rules the database itself enforces, whatever the application does. */
const RULES: Partial<Record<Name, [required: string[], properties: object]>> = {
  employees: [['employeeNo', 'noKey', 'fullName', 'departmentId', 'status'], { departmentId: num, status: { enum: ['ACTIVE', 'INACTIVE'] } }],
  users: [['username', 'nameKey', 'displayName', 'status', 'roleIds'], { status: { enum: ['PENDING', 'ACTIVE', 'SUSPENDED'] }, language: { enum: ['en', 'si', null] } }],
  account_requests: [['employeeNo', 'noKey', 'fullName', 'status'], { status: { enum: ['PENDING', 'APPROVED', 'REJECTED'] } }],
  gates: [['code', 'name', 'direction'], { direction: { enum: ['IN', 'OUT', 'BOTH'] } }],
  gate_passes: [['passNo', 'type', 'status', 'requesterId', 'departmentId', 'reasonId', 'startsAt', 'title'], {
    type: { enum: ALL_TYPES }, status: { enum: PASS_STATUSES }, firstDirection: way, startsAt: date, requesterId: num, departmentId: num,
    items: { bsonType: 'array', items: { bsonType: 'object', properties: { quantity: { ...num, minimum: 0.001 }, returnedQty: { ...num, minimum: 0 } } } } }],
  gate_movements: [['passId', 'sequenceNo', 'gateId', 'direction', 'officerId', 'method', 'occurredAt'], { direction: way, method: { enum: ['QR', 'MANUAL'] }, occurredAt: date, passId: num, officerId: num }],
  vehicles: [['registrationNo', 'key', 'ownership'], { key: str, ownership: { enum: ['COMPANY_VEHICLE', 'HIRED_VEHICLE'] } }],
  audit_logs: [['action', 'entityType', 'createdAt'], { action: str, createdAt: date }],
  security_incidents: [['title', 'severity', 'status', 'reportedBy'], { severity: { enum: ['LOW', 'MEDIUM', 'HIGH'] }, status: { enum: ['OPEN', 'RESOLVED'] } }],
  retention_policies: [['enabled'], { enabled: { bsonType: 'bool' } }],
};
const u = (key: any, partial?: any): IndexDescription => ({ key, unique: true, ...(partial && { partialFilterExpression: partial }) });
const i = (...keys: any[]): IndexDescription[] => keys.map((key) => ({ key }));
const ttl = (field: string, seconds = 0): IndexDescription => ({ key: { [field]: 1 }, expireAfterSeconds: seconds });
const isNumber = { $type: 'number' };
const INDEXES: Partial<Record<Name, IndexDescription[]>> = {
  departments: [u({ code: 1 }), u({ name: 1 })],
  employees: [u({ noKey: 1 }), ...i({ departmentId: 1, status: 1 }, { fullName: 1, _id: 1 })],
  users: [u({ nameKey: 1 }), u({ employeeId: 1 }, { employeeId: isNumber }), u({ googleSub: 1 }, { googleSub: { $type: 'string' } }), ...i({ roleIds: 1 }, { displayName: 1, _id: 1 })],
  roles: [u({ key: 1 }), u({ name: 1 })],
  account_requests: i({ status: 1, _id: 1 }),
  sessions: [u({ tokenHash: 1 }), ...i({ userId: 1 })],
  password_tokens: [u({ tokenHash: 1 }), ...i({ userId: 1 })],
  gates: [u({ code: 1 }), u({ name: 1 }), ...i({ officerIds: 1 })],
  vehicles: [u({ key: 1 })],
  workflows: [u({ passType: 1, departmentId: 1, choiceId: 1 }, { isActive: true })],
  pass_reasons: [u({ passType: 1, name: 1 })],
  gate_passes: [u({ passNo: 1 }), u({ 'qr.hash': 1 }, { 'qr.hash': { $exists: true } }), u({ requesterId: 1, clientKey: 1 }, { clientKey: { $type: 'string' } }),
    ...i({ status: 1, type: 1 }, { requesterId: 1, _id: -1 }, { departmentId: 1, _id: -1 }, { createdAt: -1 }, { submittedAt: -1 }, { returnDueAt: 1, status: 1 }, { 'employee.employeeId': 1 },
      { 'visitor.hostEmployeeId': 1 }, { responsibleEmployeeId: 1 }, { vehicleKey: 1, status: 1 }, { linkedPassId: 1 }, { recipients: 1 }, { type: 1, 'meter.startAt': -1 }, { type: 1, firstMovementAt: -1 }, { 'approvals.id': 1 }, { 'approvals.assignees': 1, status: 1 }, { 'approvals.decidedBy': 1 })],
  gate_movements: [u({ passId: 1, sequenceNo: 1 }), ...i({ occurredAt: -1 }, { gateId: 1, occurredAt: -1 }, { departmentId: 1, occurredAt: -1 }, { officerId: 1, occurredAt: -1 })],
  gate_verifications: i({ passId: 1 }),
  approval_delegations: i({ toUserId: 1 }, { fromUserId: 1 }),
  attachments: [u({ employeeId: 1 }, { employeeId: isNumber }), u({ userId: 1 }, { userId: isNumber }), ...i({ passId: 1 })],
  security_incidents: i({ reportedBy: 1 }, { passId: 1 }),
  app_events: i({ processedAt: 1, _id: 1 }),
  live_events: [ttl('at', 3600)],
  notifications: [u({ eventId: 1, userId: 1 }), ...i({ userId: 1, createdAt: -1 }, { 'email.status': 1, 'email.nextAttemptAt': 1 }, { 'push.status': 1, 'push.nextAttemptAt': 1 })],
  push_devices: [u({ endpointHash: 1 }), ...i({ userId: 1 })],
  audit_logs: i({ createdAt: -1 }, { entityType: 1, entityId: 1 }, { actorId: 1, createdAt: -1 }, { action: 1, createdAt: -1 }),
  audit_seals: [u({ logId: 1 })],
  legal_holds: i({ passId: 1 }),
  rate_limits: [ttl('expiresAt')],
  saved_items: [u({ userId: 1, kind: 1, type: 1, passId: 1, name: 1 }), ttl('expiresAt')],
};

const FILES = ['files.files', 'files.chunks'];
/** Everything the running application may do. Movements and audit records can be added and read, never changed. */
export const appPrivileges = (db: string) => {
  const appendOnly = ['gate_movements', 'audit_logs', 'audit_seals'], readOnly = ['audit_anchors', 'permissions', 'database_migrations'];
  return [...[...COLLECTIONS, ...FILES].map((collection) => ({ resource: { db, collection },
    actions: readOnly.includes(collection) ? ['find'] : appendOnly.includes(collection) ? ['find', 'insert']
      : ['find', 'insert', 'update', 'remove', ...(collection === 'live_events' ? ['changeStream'] : []), ...(FILES.includes(collection) ? ['listIndexes'] : [])] })),
  { resource: { db, collection: '' }, actions: ['dbStats', 'listCollections'] }];
};

// Written only where the record is missing, so a stopped run can simply be started again.
const put = (name: Name, _id: string, doc: object) => c[name].updateOne({ _id }, { $setOnInsert: doc }, { upsert: true });
const NEW_TYPES = ['RETURNABLE', 'NON_RETURNABLE', 'SCRAP_SELLING', 'SHIPMENT', 'TEMPORARY_GUARDROOM'];
async function reference(types?: string[]) {
  for (const [k, description] of Object.entries(PERMISSIONS)) await put('permissions', k, { description });
  for (const [passType, name, nameSi, returnRequired] of REASONS) if ((!types || types.includes(passType)) && !(await c.pass_reasons.findOne({ passType, name })))
    await c.pass_reasons.insertOne({ _id: await nextId('pass_reasons'), passType, name, nameSi, returnRequired, attachmentRequired: false, isActive: true });
  for (const passType of APPROVAL_TYPES) if (!(await c.workflows.findOne({ passType }))) {
    const steps = (passType === 'VISITOR' ? ['HOST'] : ['EXECUTIVE', 'MANAGER']).map((approverKind) => ({ name: STEP_NAMES[approverKind][0], nameSi: STEP_NAMES[approverKind][1], approverKind,
      roleId: null, userId: null, fallbackRoleId: null, remindAfterHours: approverKind === 'HOST' ? 2 : 4, escalateAfterHours: null, escalationRoleId: null }));
    await c.workflows.insertOne({ _id: await nextId('workflows'), name: words(passType) + ' default', passType, departmentId: null, version: 1, isActive: true, createdBy: null, createdAt: new Date(), steps });
  }
  for (const [type, title, body, titleSi, bodySi] of TEMPLATES) await put('notification_templates', type, { title, body, titleSi, bodySi, emailEnabled: type !== 'GATE_MOVEMENT' });
  for (const [position, category] of RETENTION.entries()) await put('retention_policies', category, { position, keepDays: null, archive: true, enabled: false, approvalRef: null, updatedBy: null, updatedAt: new Date() });
}

/** Gives old passes their official type where the record says whether the items come back. Everything else stays as it was. */
export async function classifyOldPasses() {
  const result = { returnable: 0, nonReturnable: 0, review: 0, vehicles: 0 };
  for await (const p of c.gate_passes.find({ type: { $in: ['MATERIAL', 'ASSET'] }, needsReview: { $exists: false } })) {
    const returned = (p.items ?? []).some((i: any) => i.returnedQty > 0);
    const type = p.returnRequired === true && p.returnDueAt ? 'RETURNABLE' : p.returnRequired === false && !returned ? 'NON_RETURNABLE' : null;
    if (type) await c.gate_passes.updateOne({ _id: p._id }, { $set: oldDetails(p, type) });
    else await c.gate_passes.updateOne({ _id: p._id }, { $set: { needsReview: true } });
    result[type === 'RETURNABLE' ? 'returnable' : type ? 'nonReturnable' : 'review']++;
  }
  // Old vehicle passes had no meter readings. None are invented: the reports list them as incomplete.
  for await (const p of c.gate_passes.find({ type: 'VEHICLE', vehicle: { $exists: true }, details: { $exists: false } })) {
    const v = p.vehicle;
    await c.gate_passes.updateOne({ _id: p._id }, { $set: { vehicleNo: v.registrationNo, vehicleKey: vehicleKey(v.registrationNo), oldMileage: true,
      details: { ownership: null, trip: null, vehicleType: v.vehicleType || null, driverName: v.driverName, hiringCompany: v.transportCompany || null, hireRef: v.referenceNo || null } } });
    result.vehicles++;
  }
  return result;
}
/** The new fields for an old material or asset pass. The original ones are kept. */
export const oldDetails = (p: any, type: string) => ({ type, legacyType: p.legacyType ?? p.type, needsReview: false, responsibleEmployeeId: p.asset?.responsibleEmployeeId ?? null,
  details: { direction: p.firstDirection, party: p.material?.party ?? p.asset?.destination ?? p.title, destination: p.asset?.destination ?? null, referenceNo: p.material?.referenceNo || null } });

const REFERENCE: [version: string, run: () => Promise<void>][] = [['001_reference_data', async () => {
  for (const [key, name, description, permissions] of ROLES) if (!(await c.roles.findOne({ key }))) await c.roles.insertOne({ _id: await nextId('roles'), key, name, description, isSystem: true, permissions });
  await reference();
  for (const [key, value] of Object.entries(SETTINGS)) await put('system_settings', key, { value });
}], ['002_eight_pass_types', async () => {
  await reference(NEW_TYPES);
  // New rights only. What administrators granted or removed before stays as it is.
  const added = ['pass.create.returnable', 'pass.create.non_returnable', 'pass.create.scrap_selling', 'pass.create.shipment', 'pass.create.temporary_guardroom', 'pass.extend', 'scrap.finance', 'vehicle.manage', 'vehicle.correct'];
  for (const [key, , , permissions] of ROLES) await c.roles.updateOne({ key }, { $addToSet: { permissions: { $each: permissions.filter((p) => added.includes(p)) } } });
  await c.roles.updateMany({ isSystem: false, permissions: { $in: ['pass.create.material', 'pass.create.asset'] } }, { $addToSet: { permissions: { $each: added.slice(0, 2) } } });
  await c.roles.updateMany({}, { $pull: { permissions: { $in: ['pass.create.material', 'pass.create.asset'] } } } as any);
  await c.permissions.deleteMany({ _id: { $in: ['pass.create.material', 'pass.create.asset'] as any[] } });
  // Vehicle passes were switched off before; they are an official type now.
  const old = await c.system_settings.findOne({ _id: 'modules.material' as any });
  if (old) for (const t of ['returnable', 'non_returnable']) await put('system_settings', 'modules.' + t, { value: old.value });
  if (old) await c.system_settings.updateOne({ _id: 'modules.vehicle' as any }, { $set: { value: true } });
  for (const [key, value] of Object.entries({ ...SETTINGS, version: 0 })) await put('system_settings', key, { value });
}], ['003_old_passes', async () => {
  const n = await classifyOldPasses();
  if (n.returnable + n.nonReturnable + n.review + n.vehicles) console.log(`Old passes: ${n.returnable} returnable, ${n.nonReturnable} non-returnable, ${n.review} need an administrator's decision, ${n.vehicles} vehicle passes without meter readings.`);
}], ['004_general_manager_and_limits', async () => {
  await put('permissions', 'limit.manage', { description: PERMISSIONS['limit.manage'] });
  for (const [key, name, description, permissions] of ROLES) {
    if (key === 'GENERAL_MANAGER' && !(await c.roles.findOne({ key }))) await c.roles.insertOne({ _id: await nextId('roles'), key, name, description, isSystem: true, permissions });
    if (permissions.includes('limit.manage')) await c.roles.updateOne({ key }, { $addToSet: { permissions: 'limit.manage' } });
  }
  const gm = (await c.roles.findOne({ key: 'GENERAL_MANAGER' }))!._id, [name, nameSi] = STEP_NAMES.GENERAL_MANAGER;
  // A new version with one more step. Requests already submitted keep the steps they started with.
  for (const w of await c.workflows.find({ isActive: true, passType: { $in: GM_TYPES } }).toArray()) if (!w.steps.some((s: any) => s.roleId === gm)) {
    const step = { name, nameSi, approverKind: 'ROLE', roleId: gm, userId: null, fallbackRoleId: null, remindAfterHours: 4, escalateAfterHours: null, escalationRoleId: null };
    const next = { ...w, _id: await nextId('workflows'), version: w.version + 1, createdBy: null, createdAt: new Date(), steps: [...w.steps, step] };
    await tx(async (t) => { await c.workflows.updateOne({ _id: w._id }, { $set: { isActive: false } }, t.o); await c.workflows.insertOne(next, t.o); });
  }
}], ['005_registration', async () => {
  const key = 'registration.approve';
  await put('permissions', key, { description: PERMISSIONS[key] });
  for (const [role, , , permissions] of ROLES) if (permissions.includes(key)) await c.roles.updateOne({ key: role }, { $addToSet: { permissions: key } });
  const [type, title, body, titleSi, bodySi] = TEMPLATES.find((x) => x[0] === 'ACCOUNT_REQUEST')!;
  await put('notification_templates', type, { title, body, titleSi, bodySi, emailEnabled: true });
  await put('system_settings', 'auth.registration', { value: true });
}], ['006_send_back', async () => {
  const [type, title, body, titleSi, bodySi] = TEMPLATES.find((x) => x[0] === 'PASS_SENT_BACK')!;
  await put('notification_templates', type, { title, body, titleSi, bodySi, emailEnabled: true });
}], ['007_employee_workflows', async () => {
  // Two ready-made choices. Nobody has them until someone chooses one for an employee.
  for (const [name, kind] of READY_WORKFLOWS) if (!(await c.workflows.findOne({ name, choiceId: { $ne: null } }))) {
    const _id = await nextId('workflows'), step = { name: STEP_NAMES[kind][0], nameSi: STEP_NAMES[kind][1], approverKind: kind, roleId: null, userId: null, fallbackRoleId: null, remindAfterHours: 4, escalateAfterHours: null, escalationRoleId: null };
    await c.workflows.insertOne({ _id, name, passType: 'EMPLOYEE', departmentId: null, choiceId: _id, version: 1, isActive: true, createdBy: null, createdAt: new Date(), steps: [step] });
  }
  await fillFromRegistrations();
}]];

/** Accounts approved earlier: the phone and email people gave go to their employee record where it has none. */
export async function fillFromRegistrations() {
  for await (const l of c.audit_logs.find({ action: 'registration.approve' })) {
    const r = l.after?.requestId && (await c.account_requests.findOne({ _id: l.after.requestId, status: 'APPROVED' }));
    if (r) for (const k of ['phone', 'email']) if (r[k]) await c.employees.updateOne({ _id: l.after.employeeId, [k]: { $in: [null, ''] } }, { $set: { [k]: r[k] } });
  }
}

export async function migrate(withReference = true, later: string[] = []) {
  const have = new Set((await database.listCollections({}, { nameOnly: true }).toArray()).map((x) => x.name));
  for (const name of COLLECTIONS) {
    const rule = RULES[name], validator = rule && { $jsonSchema: { bsonType: 'object', required: rule[0], properties: rule[1] } };
    if (!have.has(name)) await database.createCollection(name, validator && { validator });
    else if (validator) await database.command({ collMod: name, validator });
    if (INDEXES[name]) await c[name].createIndexes(INDEXES[name]);
  }
  // Replaced by the index with choiceId, which allows several workflows for chosen employees.
  await c.workflows.dropIndex('passType_1_departmentId_1').catch((e) => { if (e.codeName !== 'IndexNotFound') throw e; });
  for (const f of FILES) if (!have.has(f)) await database.createCollection(f);
  await database.collection('files.files').createIndex({ filename: 1, uploadDate: 1 });
  await database.collection('files.files').createIndex({ 'metadata.scan': 1 });
  await database.collection('files.chunks').createIndex({ files_id: 1, n: 1 }, { unique: true });
  const applied: string[] = [];
  if (withReference) for (const [_id, run] of REFERENCE) if (!later.includes(_id) && !(await c.database_migrations.findOne({ _id }))) {
    await run();
    await c.database_migrations.insertOne({ _id, appliedAt: new Date() });
    applied.push(_id);
  }
  return applied;
}
if (import.meta.main) {
  try {
    const applied = await migrate();
    console.log(`${database.databaseName}: ${applied.length ? 'applied ' + applied.join(', ') : 'up to date'}.`);
  } catch (e: any) { console.error(e.message); process.exitCode = 1; }
  await client.close();
}
