// The official pass types: what each one asks for, records and refuses.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ago, as, c, close, draft, employeeId, gate, inMinutes, issued, jobs, move, pass, reason, setPass, settings, status, submitted, verify } from './helpers.ts';

const { config } = await import('../src/config/config.ts'); // after helpers.ts has set the environment
after(close);
let plate = 100;
const newPlate = () => `CAB-${++plate}`;
const vehicle = async (over: any = {}) => ({ type: 'VEHICLE', reasonId: await reason('VEHICLE', 'Delivery'), ownership: 'COMPANY_VEHICLE', vehicleNo: newPlate(), vehicleType: 'Van', trip: 'RETURNS', driverName: 'Sunil',
  responsibleEmployeeId: await employeeId('E1005'), destination: 'Colombo', ...over });
const hired = (over = {}) => vehicle({ ownership: 'HIRED_VEHICLE', hiringCompany: 'Lanka Transport', ...over });
const line = (over = {}) => ({ code: 'A-1', description: 'Pump', quantity: 2, uom: 'pcs', ...over });
const goods = async (type: string, over: any = {}) => ({ type, reasonId: await reason(type, 'Other'), party: 'ABC Engineering', responsibleEmployeeId: await employeeId('E1005'), returnDueAt: type === 'RETURNABLE' ? inMinutes(600) : null, items: [line()], ...over });
const set = async (key: string, value: unknown) => { await c.system_settings.updateOne({ _id: key as any }, { $set: { value } }, { upsert: true }); await settings.loadSettings(); };
const fields = (r: any) => r.error.details.map((d: any) => d.field).sort();
const create = async (body: object, user = 'employee') => (await as(user)).call('POST', '/passes', { purpose: 'Test', startsAt: inMinutes(5), returnDueAt: inMinutes(120), ...body });

test('every type has its own reference series', async () => {
  const year = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 4);
  assert.match((await pass(await draft('employee'))).passNo, new RegExp(`^EMP-${year}-\\d{6}$`));
  assert.match((await pass(await draft('employee', await vehicle()))).passNo, /^VEH-/);
  assert.match((await pass(await draft('employee', await goods('NON_RETURNABLE')))).passNo, /^NRT-/);
  const made = await Promise.all(Array.from({ length: 12 }, () => draft('employee')));
  assert.equal(new Set(await Promise.all(made.map(async (id) => (await pass(id)).passNo))).size, 12);
  const admin = await as('admin'), { version } = await admin.ok('GET', '/settings');
  assert.equal((await admin.call('PUT', '/settings', { version, values: { 'prefix.vehicle': 'EMP' } })).status, 422, 'two types cannot share a prefix');
});

test('vehicle passes need an ownership type and its own details', async () => {
  const { ownership: _o, ...none } = await vehicle();
  assert.ok(fields(await create(none)).includes('ownership'));
  assert.equal((await create({ ...none, ownership: 'BORROWED' })).status, 422);
  assert.deepEqual(fields(await create({ ...(await vehicle()), vehicleNo: '' })), ['vehicleNo']);
  assert.deepEqual(fields(await create({ ...(await hired()), hiringCompany: '' })), ['hiringCompany']);
  assert.deepEqual(fields(await create(await vehicle({ trip: 'ONE_WAY' }))), ['trip'], 'company vehicles come back');
  const id = await draft('employee', await vehicle({ hiringCompany: 'left over from another choice' }));
  assert.equal((await pass(id)).details.hiringCompany, undefined);
});

test('company vehicle: both readings are required and the server calculates the distance', async () => {
  const { id, code } = await issued('employee', await vehicle());
  const v = await verify(code);
  assert.deepEqual([v.direction, v.reading.need, v.reading.start], ['OUT', 'start', null]);
  await assert.rejects(move(code), /start meter reading/);
  assert.equal(await status(id), 'ISSUED', 'nothing starts without a reading');
  for (const bad of [-1, 'x', 45250.55]) assert.equal((await (await as('security')).call('POST', '/gate/movements', { verificationId: v.verificationId, reading: bad })).status, 422);
  await move(code, { reading: 45250 });
  const back = await verify(code);
  assert.deepEqual([back.direction, back.reading.need, back.reading.start], ['IN', 'end', 45250]);
  await assert.rejects(move(code), /end meter reading/);
  await assert.rejects(move(code, { reading: 45249 }), /cannot be lower/);
  const done = await move(code, { reading: 45385.5, distance: 9999 });
  assert.deepEqual([done.status, done.distance], ['COMPLETED', 135.5]);
  const m = (await pass(id)).meter;
  assert.ok(m.startBy && m.endBy && m.startAt < m.endAt && m.unit === 'km');
  assert.equal((await verify(code)).code, 'ALREADY_USED');
});

test('a vehicle cannot be on two journeys, even when both start at the same moment', async () => {
  const body = await vehicle(), a = await issued('employee', body), b = await issued('employee', { ...body, vehicleNo: body.vehicleNo.replace('-', ' ').toLowerCase() });
  const r = await Promise.allSettled([move(a.code, { reading: 100 }), move(b.code, { reading: 100 })]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  const first = r[0].status === 'fulfilled' ? a : b, second = first === a ? b : a;
  await assert.rejects(move(second.code, { reading: 100 }), /VEHICLE_BUSY/);
  await move(first.code, { reading: 150 });
  await assert.rejects(move(second.code, { reading: 120 }), /last recorded reading, 150/);
  await move(second.code, { reading: 150 });
});

test('hired vehicle that does not come back: an authorised person completes the journey', async () => {
  const { id, code } = await issued('employee', await hired({ trip: 'ONE_WAY' }));
  assert.equal((await move(code, { reading: 82100 })).status, 'ACTIVE');
  assert.equal((await verify(code)).code, 'AWAITING_COMPLETION');
  const end = { reading: 82180, note: 'Photo from the driver' };
  assert.equal((await (await as('employee')).call('POST', `/passes/${id}/journey-end`, end)).status, 404);
  const s = await as('security');
  config.gateMovements = false; // the public server
  assert.equal((await s.call('POST', `/passes/${id}/journey-end`, end)).status, 404, 'an officer does this at the gate only');
  config.gateMovements = true;
  const all = await Promise.all([s.call('POST', `/passes/${id}/journey-end`, end), s.call('POST', `/passes/${id}/journey-end`, end)]);
  assert.deepEqual(all.map((x) => x.status).sort(), [200, 409], 'completed once');
  assert.equal((await pass(id)).meter.distance, 80);
});

test('hired vehicle that arrives first: the journey starts when it leaves', async () => {
  const { id, code } = await issued('employee', await hired({ trip: 'ARRIVES_FIRST' }));
  const v = await verify(code);
  assert.deepEqual([v.direction, v.reading], ['IN', null]);
  await move(code);
  assert.equal((await pass(id)).meter, undefined);
  await move(code, { reading: 500 });
  assert.equal(await status(id), 'ACTIVE');
  await (await as('security')).ok('POST', `/passes/${id}/journey-end`, { reading: 512.4, note: 'Hire company log' });
  assert.deepEqual([await status(id), (await pass(id)).meter.distance], ['COMPLETED', 12.4]);
});

test('meter corrections and odometer resets are authorised, explained and kept', async () => {
  const { id, code } = await issued('employee', await vehicle());
  await move(code, { reading: 99900 });
  const manager = await as('manager'), reset = { before: 99950, after: 10, reason: 'Odometer replaced' };
  assert.equal((await (await as('security')).call('POST', `/passes/${id}/odometer-reset`, reset)).status, 403);
  await manager.ok('POST', `/passes/${id}/odometer-reset`, reset);
  assert.equal((await move(code, { reading: 40 })).distance, 80);
  const fix = { which: 'end', reading: 45, reason: 'Misread digit' };
  assert.equal((await (await as('employee')).call('POST', `/passes/${id}/meter-correction`, fix)).status, 403);
  assert.equal((await manager.call('POST', `/passes/${id}/meter-correction`, { ...fix, reading: 5 })).status, 422);
  assert.equal((await manager.ok('POST', `/passes/${id}/meter-correction`, fix)).distance, 85);
  const [k] = (await pass(id)).meter.corrections;
  assert.deepEqual([k.from, k.to, k.distanceBefore, k.distance, k.reason], [40, 45, 80, 85, 'Misread digit']);
  assert.ok(await c.audit_logs.findOne({ action: 'vehicle.meter_corrected', entityId: String(id) }));
  const r = await manager.call('GET', '/reports/meter-corrections');
  assert.equal(r.data[0].to, 45);
});

test('mileage reports add up completed journeys only', async () => {
  const manager = await as('manager'), before = (await manager.call('GET', '/reports/vehicles')).meta.sum.value;
  const { code } = await issued('employee', await hired());
  await move(code, { reading: 10 });
  assert.equal((await manager.call('GET', '/reports/vehicles')).meta.sum.value, before, 'not finished yet');
  assert.ok((await manager.ok('GET', '/reports/journeys-active')).length);
  await move(code, { reading: 35 });
  assert.equal(Math.round(((await manager.call('GET', '/reports/vehicles')).meta.sum.value - before) * 10) / 10, 25);
  const day = (await manager.ok('GET', '/reports/distance-day'))[0];
  assert.equal(Math.round((day.companyKm + day.hiredKm) * 10) / 10, day.totalKm);
  for (const key of ['distance-week', 'distance-month', 'distance-vehicle', 'distance-driver', 'distance-department', 'company-vehicles', 'hired-vehicles', 'journeys-incomplete', 'journeys-overdue', 'approvals', 'returnable-passes', 'non-returnable', 'shipments', 'guardroom-records'])
    assert.equal((await manager.call('GET', '/reports/' + key)).status, 200, key);
  assert.equal((await (await as('admin')).call('GET', '/reports/deliveries')).status, 200);
});

test('returnable: damage opens an incident, dates can be extended, missing items need an authorised closure', async () => {
  const { id, code } = await issued('employee', await goods('RETURNABLE', { items: [line(), line({ code: 'A-2', quantity: 5 })] }));
  const q = (a: number, b: number, more = {}) => ({ items: [{ itemId: 1, quantity: a, ...more }, { itemId: 2, quantity: b }] });
  await move(code, q(2, 5));
  await move(code, { ...q(1, 0, { damaged: true }), note: 'Cracked' });
  assert.match((await c.security_incidents.findOne({ passId: id }))!.description, /1 pcs Pump. Cracked/);
  await assert.rejects(move(code, q(2, 0)), /only 1/);
  const manager = await as('manager'), later = inMinutes(3000);
  assert.equal((await (await as('employee')).call('POST', `/passes/${id}/extend`, { returnDueAt: later, reason: 'Parts late' })).status, 403);
  assert.equal((await manager.call('POST', `/passes/${id}/extend`, { returnDueAt: inMinutes(1), reason: 'Parts late' })).status, 422);
  await manager.ok('POST', `/passes/${id}/extend`, { returnDueAt: later, reason: 'Parts late' });
  assert.equal((await pass(id)).returnDueAt.toISOString(), later);
  await manager.ok('POST', `/passes/${id}/close`, { reason: 'Lost by the repair company' });
  const p = await pass(id);
  assert.deepEqual([p.status, p.items.map((i: any) => i.missingQty)], ['COMPLETED', [1, 5]]);
});
test('two officers cannot accept the same return twice', async () => {
  const { id, code } = await issued('employee', await goods('RETURNABLE')), items = [{ itemId: 1, quantity: 2 }];
  await move(code, { items });
  await Promise.allSettled([move(code, { items }), move(code, { items }), move(code, { items })]);
  assert.equal((await pass(id)).items[0].returnedQty, 2);
  assert.equal(await c.gate_movements.countDocuments({ passId: id }), 2);
});
test('non-returnable goods need no return date and leave once', async () => {
  const { id, code } = await issued('employee', await goods('NON_RETURNABLE'));
  assert.equal((await pass(id)).returnDueAt, null);
  assert.equal((await move(code, { items: [{ itemId: 1, quantity: 2 }] })).status, 'COMPLETED');
  await assert.rejects(move(code, { items: [{ itemId: 1, quantity: 2 }] }), /ALREADY_USED/);
});

const scrap = async (items: object[]) => ({ type: 'SCRAP_SELLING', reasonId: await reason('SCRAP_SELLING', 'Scrap sale'), category: 'Metal scrap', buyer: 'K. Silva', buyerContact: '0771234567', vehicleNo: 'LX-9', driverName: 'Ajith', responsibleEmployeeId: await employeeId('E1005'), items });
test('scrap: net weight and sale value are calculated, money is restricted', async () => {
  const s = { code: 'S-1', description: 'Steel offcuts', uom: 'kg', grossWeight: 120.5, tareWeight: 20.25, rate: 85.5, quantity: 1 };
  assert.deepEqual(fields(await create(await scrap([{ ...s, tareWeight: 130 }]))), ['items.0.tareWeight']);
  assert.equal((await create(await scrap([{ ...s, grossWeight: -1 }]))).status, 422);
  assert.deepEqual(fields(await create({ ...(await scrap([s])), category: 'Gold' })), ['category']);
  const { id, code } = await issued('employee', await scrap([s, { code: 'S-2', description: 'Drums', uom: 'pcs', quantity: 3, rate: 100 }]));
  const p = await pass(id);
  assert.deepEqual(p.items.map((i: any) => [i.quantity, i.value]), [[100.25, 8571.38], [3, 300]]);
  assert.notEqual(p.details.buyerContact, '0771234567', 'stored encrypted');
  const at = await verify(code), officer = await (await as('security')).ok('GET', `/passes/${id}`);
  assert.ok(at.pass.items.every((i: any) => !('value' in i) && !('rate' in i)) && officer.items.every((i: any) => !('value' in i)) && officer.saleValue === null);
  assert.equal((await (await as('manager')).ok('GET', `/passes/${id}`)).saleValue, 8871.38);
  assert.equal((await (await as('hr')).call('GET', '/reports/scrap')).status, 403);
  await assert.rejects(move(code, { items: [{ itemId: 1, quantity: 99.5 }, { itemId: 2, quantity: 3 }] }), /must match/);
  await set('gate.scrap_tolerance_percent', 1);
  assert.equal((await move(code, { items: [{ itemId: 1, quantity: 99.5 }, { itemId: 2, quantity: 3 }] })).status, 'COMPLETED');
  assert.equal((await pass(id)).items[0].verifiedQty, 99.5);
  assert.equal((await (await as('manager')).call('GET', '/reports/scrap')).meta.sum.value, 8871.38);
  await set('gate.scrap_tolerance_percent', 0);
});

test('shipments: export details, configured required fields, confidential references, vehicle link', async () => {
  const ship = async (over = {}) => ({ type: 'SHIPMENT', reasonId: await reason('SHIPMENT', 'Customer order'), shipmentType: 'DOMESTIC', shipmentNo: 'SH-1', customer: 'Hospital Ltd', destination: 'Kandy', deliveryNote: 'DN-1', invoiceNo: 'INV-77', responsibleEmployeeId: await employeeId('E1005'), items: [line({ cartons: 4 })], ...over });
  const a = await draft('employee', await ship({ containerNo: 'C-1' }));
  assert.equal((await pass(a)).details.containerNo, undefined, 'domestic shipments have no container');
  await set('fields.required', ['SHIPMENT.containerNo']);
  assert.equal((await create(await ship())).status, 200);
  assert.deepEqual(fields(await create(await ship({ shipmentType: 'EXPORT' }))), ['containerNo']);
  await set('fields.required', []);
  const truck = await issued('employee', await hired()), linkedPassNo = (await pass(truck.id)).passNo;
  assert.deepEqual(fields(await create(await ship({ linkedPassNo: 'VEH-2000-000001' }))), ['linkedPassNo']);
  const { code } = await issued('employee', await ship({ linkedPassNo }));
  const v = await verify(code);
  assert.ok(!JSON.stringify(v).includes('INV-77'), 'the gate does not see invoice numbers');
  assert.deepEqual((await verify(truck.code)).pass.linked.map((x: any) => x.status), ['ISSUED'], 'the officer sees what travels with the vehicle');
  await move(truck.code, { reading: 5 });
  assert.equal((await verify(code)).ok, true, 'the goods still need their own check');
  assert.equal((await move(code, { items: [{ itemId: 1, quantity: 2 }] })).status, 'COMPLETED');
});

test('visitors: group, badge return and a message to the host', async () => {
  const { id, code } = await issued('security', { type: 'VISITOR', reasonId: await reason('VISITOR', 'Meeting'), visitorName: 'B. Fernando', hostEmployeeId: await employeeId('E1005'), groupSize: 3, idRef: '901234567V' });
  assert.equal(JSON.stringify(await c.audit_logs.find().toArray()).includes('901234567V'), false, 'ID numbers stay out of the audit log');
  const v = await verify(code);
  assert.ok(v.pass.facts.some((f: any) => f.key === 'groupSize' && f.value === 3));
  await move(code, { badgeNo: 'V-1' });
  while (await jobs.processEvents());
  assert.ok((await (await as('employee')).ok('GET', '/notifications')).some((n: any) => n.type === 'VISITOR_ARRIVED' && n.title.includes('B. Fernando')));
  await move(code, { badgeReturned: true });
  assert.equal((await pass(id)).visitor.badgeReturned, true);
});

const record = async (over = {}) => ({ gateId: await gate('MAIN'), departmentId: (await c.departments.findOne({ code: 'PROD' }))!._id, reasonId: await reason('TEMPORARY_GUARDROOM', 'Urgent short exit'), person: 'Dev Machine Operator', employeeNo: 'E1005', direction: 'OUT', remarks: 'Called home', ...over });
test('temporary guardroom records inform people and never ask for approval', async () => {
  for (const u of ['employee', 'manager', 'admin']) assert.equal((await (await as(u)).call('POST', '/guardroom', await record())).status, 403, u);
  assert.equal((await create({ ...(await record()), type: 'TEMPORARY_GUARDROOM' }, 'security')).status, 422, 'not through the approval path');
  const pending = async (u: string) => [(await (await as(u)).ok('GET', '/dashboard')).approvals.pending, (await (await as(u)).call('GET', '/approvals')).meta.total, (await (await as(u)).ok('GET', '/dashboard')).passes?.pending];
  const before = await Promise.all(['executive', 'manager', 'hr'].map(pending));
  const s = await as('security'), { id, passNo } = await s.ok('POST', '/guardroom', await record({ returnDueAt: inMinutes(60) }));
  assert.match(passNo, /^TGP-/);
  assert.deepEqual(await Promise.all(['executive', 'manager', 'hr'].map(pending)), before, 'no approval task anywhere');
  const p = await pass(id);
  assert.deepEqual([p.status, p.approvals, p.qr], ['RECORDED', [], []]);
  await jobs.processEvents();
  await jobs.processEvents();
  for (const u of ['manager', 'hr']) {
    const me = await as(u), n = (await me.ok('GET', '/notifications')).filter((x: any) => x.type === 'GUARDROOM_RECORD' && x.body.includes(passNo));
    assert.equal(n.length, 1, u);
    assert.match(n[0].body, /No approval is required\./);
    const d = await me.ok('GET', `/passes/${id}`);
    assert.deepEqual([d.workflowMode, d.approvals, d.actions.showQr, d.actions.revoke], ['NOTIFICATION_ONLY', [], false, false]);
    await me.ok('POST', `/passes/${id}/acknowledge`);
  }
  assert.equal((await (await as('employee2')).call('GET', `/passes/${id}`)).status, 404, 'not informed, no access');
  assert.equal((await s.call('GET', `/passes/${id}/qr`)).status, 403);
  assert.equal(await status(id), 'RECORDED', 'reading it approves nothing');
  // It can never be used like an approved pass.
  assert.equal((await s.ok('POST', '/gate/verify', { gateId: await gate('MAIN'), passId: id })).code, 'NOTIFICATION_ONLY');
  const [found] = await s.ok('GET', `/gate/lookup?by=PASS_REFERENCE&q=${passNo}&gateId=${await gate('MAIN')}`);
  assert.deepEqual([found.allowed, found.notificationOnly], [false, true]);
  // Actual times are recorded separately, under the company's procedure.
  assert.equal((await s.call('POST', `/passes/${id}/guardroom-movement`, {})).status, 422);
  assert.equal((await (await as('security2')).call('POST', `/passes/${id}/guardroom-movement`, { procedureFollowed: true })).status, 404, 'another gate');
  assert.equal((await s.ok('POST', `/passes/${id}/guardroom-movement`, { procedureFollowed: true })).status, 'ACTIVE');
  assert.equal((await s.ok('POST', `/passes/${id}/guardroom-movement`, { procedureFollowed: true })).status, 'COMPLETED');
  await set('guardroom.procedure', '');
  const second = await s.ok('POST', '/guardroom', await record());
  assert.equal((await s.call('POST', `/passes/${second.id}/guardroom-movement`, { procedureFollowed: true })).status, 403, 'off until a procedure is entered');
  assert.equal((await s.call('POST', `/passes/${second.id}/cancel`, {})).status, 422, 'a reason is required');
  await setPass(second.id, { validUntil: ago(10) });
  await jobs.sweep();
  assert.equal(await status(second.id), 'EXPIRED');
  assert.equal((await (await as('admin')).call('POST', '/workflows', { name: 'x', passType: 'TEMPORARY_GUARDROOM', steps: [{ name: 'x', approverKind: 'MANAGER' }] })).status, 422, 'no approval workflow can be added');
});
test('guardroom recipient rules', async () => {
  const exec2 = (await c.users.findOne({ username: 'executive2' }))!._id;
  await set('guardroom.rules', [{ gateId: await gate('MAIN'), executive: true, manager: false, roleIds: [], userIds: [exec2] }]);
  const s = await as('security'), b = await record(), r = await s.ok('GET', `/guardroom/recipients?departmentId=${b.departmentId}&gateId=${b.gateId}&reasonId=${b.reasonId}`);
  assert.deepEqual(r.required.map((x: number) => r.people.find((p: any) => p.id === x).displayName).sort(), ['Dev Operations Executive', 'Dev Production Executive']);
  const { id } = await s.ok('POST', '/guardroom', { ...b, recipientIds: [] });
  assert.ok((await pass(id)).recipients.includes(exec2), 'required people are informed even if the officer picks nobody');
  await set('guardroom.rules', []);
});

test('without a QR code: employee, vehicle and reference numbers', async () => {
  const s = await as('security'), gateId = await gate('MAIN'), find = (by: string, q: string, user = s, g = gateId) => user.call('GET', `/gate/lookup?by=${by}&q=${encodeURIComponent(q)}&gateId=${g}`);
  const person = await issued('employee2', { startsAt: inMinutes(2) }), waiting = await submitted('employee2');
  const r = (await find('EMPLOYEE_NUMBER', ' e1009 ')).data;
  assert.equal(r.find((x: any) => x.id === person.id).allowed, true);
  assert.deepEqual([r.find((x: any) => x.id === waiting).allowed, r.find((x: any) => x.id === waiting).code], [false, 'NOT_APPROVED']);
  assert.deepEqual((await find('EMPLOYEE_NUMBER', 'E100')).data, [], 'part of a number finds nobody');
  assert.equal((await find('EMPLOYEE_NUMBER', 'E1009', await as('employee'))).status, 403);
  assert.equal((await find('EMPLOYEE_NUMBER', 'E1009', s, await gate('STORES'))).status, 403, 'not assigned to that gate');
  const body = await vehicle(), truck = await issued('employee', body);
  const [hit] = (await find('VEHICLE_NUMBER', body.vehicleNo.replace('-', '').toLowerCase())).data;
  assert.equal(hit.id, truck.id);
  // The same path as a QR code, with every type-specific rule.
  const v = await s.ok('POST', '/gate/verify', { gateId, passId: hit.id, lookup: 'VEHICLE_NUMBER' }), go = (more: object) => s.call('POST', '/gate/movements', { verificationId: v.verificationId, ...more });
  assert.equal((await go({ reading: 700 })).status, 422, 'identity not confirmed');
  assert.equal((await go({ identityChecked: true })).status, 422, 'no reading');
  assert.equal((await go({ identityChecked: true, reading: 700 })).status, 200);
  assert.equal((await c.gate_movements.findOne({ passId: hit.id }))!.verificationMethod, 'VEHICLE_NUMBER');
  // A simultaneous QR scan and manual check record one exit.
  const other = await issued('employee'), m = await s.ok('POST', '/gate/verify', { gateId, passId: other.id }), q = await verify(other.code);
  const both = await Promise.all([s.call('POST', '/gate/movements', { verificationId: m.verificationId, identityChecked: true }), s.call('POST', '/gate/movements', { verificationId: q.verificationId })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  // Revoked between the check and the confirmation.
  const late = await issued('employee'), w = await s.ok('POST', '/gate/verify', { gateId, passId: late.id });
  await (await as('manager')).ok('POST', `/passes/${late.id}/revoke`, { reason: 'Cancelled trip' });
  assert.equal((await s.call('POST', '/gate/movements', { verificationId: w.verificationId, identityChecked: true })).status, 409);
  // An employee who left the company cannot go out on an old pass.
  const old = await issued('employee2');
  await c.employees.updateOne({ employeeNo: 'E1009' }, { $set: { status: 'INACTIVE' } });
  assert.equal((await s.ok('POST', '/gate/verify', { gateId, passId: old.id })).code, 'EMPLOYEE_INACTIVE');
  await c.employees.updateOne({ employeeNo: 'E1009' }, { $set: { status: 'ACTIVE' } });
});
