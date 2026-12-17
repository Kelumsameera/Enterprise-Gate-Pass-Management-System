import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { ago, approval, as, c, close, draft, employeeId, gate, inMinutes, issued, jobs, move, pass, qr, reason, resetLimits, setPass, settings, status, submitted, username, verify } from './helpers.ts';

after(close);
beforeEach(resetLimits);

const item = (over = {}) => ({ code: 'M-1', description: 'Mould', quantity: 10, uom: 'pcs', ...over });
const material = async (type = 'RETURNABLE', over = {}) => ({ type, reasonId: await reason(type, 'Other'), direction: 'OUT', party: 'ABC Engineering', responsibleEmployeeId: await employeeId('E1005'), items: [item(), item({ code: 'M-2', description: 'Jig', quantity: 1.5, uom: 'kg' })], ...over });

test('employee pass: executive, manager, issue, exit, return, completed', async () => {
  const id = await submitted();
  assert.equal(await status(id), 'PENDING_EXECUTIVE');
  const a1 = await approval(id);
  assert.equal(a1.username, 'executive');
  assert.equal((await (await as('employee')).call('GET', `/passes/${id}/qr`)).status, 403, 'no QR before approval');
  await (await as('executive')).ok('POST', `/approvals/${a1.id}/decision`, { decision: 'APPROVE' });
  assert.equal(await status(id), 'PENDING_MANAGER');
  const a2 = await approval(id);
  assert.equal(a2.username, 'manager');
  await (await as('manager')).ok('POST', `/approvals/${a2.id}/decision`, { decision: 'APPROVE' });
  assert.equal(await status(id), 'ISSUED');
  assert.match((await (await as('employee')).ok('GET', `/passes/${id}/qr`)).image, /^data:image\/png/);
  const pdf = await (await as('employee')).raw('GET', `/passes/${id}/pdf`);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');

  const code = await qr(id), out = await verify(code);
  assert.deepEqual([out.ok, out.direction], [true, 'OUT']);
  assert.equal(await status(id), 'ISSUED', 'verification alone records nothing');
  assert.equal((await move(code)).status, 'ACTIVE');
  const back = await move(code);
  assert.deepEqual([back.direction, back.status], ['IN', 'COMPLETED']);
  assert.equal((await verify(code)).code, 'ALREADY_USED');
});

test('approval: self, unassigned, out-of-order, double and commentless decisions are refused', async () => {
  const id = await submitted('executive');
  const a = await approval(id);
  assert.notEqual(a.username, 'executive', 'routed past the requester');
  const decide = async (u: string, aid: number, b: object = { decision: 'APPROVE' }) => (await as(u)).call('POST', `/approvals/${aid}/decision`, b);
  assert.equal((await decide('executive', a.id)).status, 403);
  for (const u of ['employee', 'admin', 'hr', 'manager2']) assert.equal((await decide(u, a.id)).status, 403, u);
  const step2 = (await pass(id)).approvals[1], later = { id: step2.id, username: await username(step2.assignees[0]) };
  assert.equal((await decide(later.username, later.id)).status, 409, 'step 2 before step 1');
  assert.equal((await decide(a.username, a.id, { decision: 'REJECT' })).status, 422, 'reason is mandatory');
  assert.equal((await decide(a.username, a.id, { decision: 'REJECT', comment: 'Busy shift' })).status, 200);
  assert.equal((await decide(a.username, a.id)).status, 409);
  assert.equal(await status(id), 'REJECTED');
});

test('a request on behalf of an approver cannot be approved by that approver', async () => {
  const id = await submitted('hr', { employeeId: await employeeId('E1003') });
  const people = await Promise.all((await pass(id)).approvals.flatMap((a: any) => a.assignees).map(username));
  assert.ok(people.every((p) => p !== 'executive' && p !== 'hr'));
  assert.equal((await (await as('employee')).call('POST', '/passes', { type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Personal'), purpose: 'x', startsAt: inMinutes(5), returnDueAt: inMinutes(9), employeeId: await employeeId('E1009') })).status, 403);
});

test('approvers see the earlier passes of the person, and others do not', async () => {
  const { id: old } = await issued('employee', { purpose: 'old' }), id = await submitted('employee', { purpose: 'new' }), { id: other } = await issued('employee2', { purpose: 'other' });
  for (const u of ['executive', 'manager']) {
    const me = await as(u), r = await me.ok('GET', `/passes/${id}/earlier`);
    assert.ok(r.total >= 1 && r.recent >= 1 && r.passes.length <= 5);
    const all = await me.ok('GET', `/passes?employeeId=${r.employeeId}&pageSize=100`);
    assert.ok(all.some((p: any) => p.id === old) && !all.some((p: any) => p.id === other), 'the list shows one person');
  }
  assert.ok((await (await as('executive')).ok('GET', `/passes/${id}/earlier`)).passes.some((p: any) => p.id === old && p.canOpen));
  for (const u of ['employee', 'employee2', 'security']) assert.equal((await (await as(u)).call('GET', `/passes/${id}/earlier`)).status, 403);
  assert.equal((await (await as('executive')).call('GET', `/passes/${other}/earlier`)).status, 404, 'another department');
});

test('limits: each department has its own, and only HR and its managers change it', async () => {
  const hr = await as('hr'), m = await as('manager'), departments = await hr.ok('GET', '/limits'), prod = departments.find((d: any) => d.name === 'Production').id, hrDept = departments.find((d: any) => d.name === 'Human Resources').id;
  const used = await c.gate_passes.countDocuments({ type: 'EMPLOYEE', 'employee.employeeNo': 'E1005', status: { $nin: ['DRAFT', 'REJECTED', 'CANCELLED', 'EXPIRED'] } }), none = { week: null, month: null, year: null };
  assert.deepEqual((await m.ok('GET', '/limits')).map((d: any) => d.id), [prod]);
  assert.equal((await m.call('PUT', `/limits/${hrDept}`, none)).status, 404, 'another department');
  for (const u of ['employee', 'executive', 'security']) assert.equal((await (await as(u)).call('PUT', `/limits/${prod}`, none)).status, 403);
  await m.ok('PUT', `/limits/${prod}`, { ...none, year: used + 1 });
  const me = await as('employee'), ids = [await draft('employee'), await draft('employee')];
  const both = await Promise.all(ids.map((id) => me.call('POST', `/passes/${id}/submit`)));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 422], 'the last place is taken once');
  assert.equal((await me.ok('GET', `/limits/usage?employeeId=${await employeeId('E1005')}&at=${new Date().toISOString()}`))[0].used, used + 1);
  assert.equal((await me.call('GET', `/limits/usage?employeeId=${await employeeId('E1009')}&at=${new Date().toISOString()}`)).status, 403);
  await submitted('employee2'); // another department is not affected
  const id = ids[both.findIndex((r) => r.status === 200)];
  await me.ok('POST', `/passes/${id}/cancel`, {});
  await me.ok('POST', `/passes/${ids.find((x) => x !== id)}/submit`); // a cancelled request gives its place back
  for (const p of ['week', 'month']) { await hr.ok('PUT', `/limits/${prod}`, { ...none, [p]: 0 }); assert.equal((await me.call('POST', `/passes/${await draft('employee')}/submit`)).status, 422, p); }
  await hr.ok('PUT', `/limits/${prod}`, none);
});

test('goods need the General Manager last, or the person the General Manager names', async () => {
  for (const type of ['RETURNABLE', 'NON_RETURNABLE']) {
    const id = await submitted('employee', await material(type, type === 'RETURNABLE' ? {} : { returnDueAt: null }));
    assert.deepEqual((await pass(id)).approvals.map((a: any) => a.name), ['Executive approval', 'Manager approval', 'General Manager approval']);
  }
  const id = await submitted('employee', await material()), gm = await as('gm'), other = await as('manager2');
  for (const u of ['executive', 'manager']) await (await as(u)).ok('POST', `/approvals/${(await approval(id)).id}/decision`, { decision: 'APPROVE' });
  const last = (await approval(id)).id, yes = { decision: 'APPROVE' };
  assert.equal((await other.call('POST', `/approvals/${last}/decision`, yes)).status, 403, 'not named yet');
  const { candidates } = await gm.ok('GET', '/delegations');
  await gm.ok('POST', '/delegations', { toUserId: candidates.find((x: any) => x.displayName === 'Dev Plant Manager').id, startsAt: ago(60), endsAt: inMinutes(60) });
  assert.equal((await other.ok('POST', `/approvals/${last}/decision`, yes)).status, 'ISSUED');
  const a = (await pass(id)).approvals.at(-1);
  assert.deepEqual([await username(a.decidedBy), await username(a.onBehalfOf)], ['manager2', 'gm'], 'both names are kept');
});

test('concurrent approvals: exactly one succeeds', async () => {
  const id = await submitted(), a = await approval(id), u = await as(a.username);
  const r = await Promise.all(Array.from({ length: 8 }, () => u.call('POST', `/approvals/${a.id}/decision`, { decision: 'APPROVE' })));
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409, 409, 409, 409, 409, 409, 409]);
  assert.equal(await status(id), 'PENDING_MANAGER');
});

test('concurrent gate confirmation: one movement, retries are idempotent', async () => {
  const { id, code } = await issued();
  const v = await Promise.all(Array.from({ length: 6 }, () => verify(code)));
  const s = await as('security');
  const r = await Promise.all(v.map((x) => s.call('POST', '/gate/movements', { verificationId: x.verificationId })));
  assert.equal(r.filter((x) => x.status === 200).length, 1);
  assert.ok(r.filter((x) => x.status !== 200).every((x) => x.status === 409));
  const won = v[r.findIndex((x) => x.status === 200)];
  assert.equal((await s.ok('POST', '/gate/movements', { verificationId: won.verificationId })).repeated, true);
  assert.equal(await c.gate_movements.countDocuments({ passId: id }), 1);
});

test('replay protection: cooldown, expired verification, another officer\'s verification', async () => {
  const { code } = await issued();
  const s = settings.getSettings();
  s['gate.min_seconds_between_movements'] = 60;
  await move(code);
  assert.equal((await verify(code)).code, 'DUPLICATE_SCAN');
  s['gate.min_seconds_between_movements'] = 0;
  const v = await verify(code);
  assert.equal((await (await as('security2')).call('POST', '/gate/movements', { verificationId: v.verificationId })).status, 404);
  await c.gate_verifications.updateOne({ _id: v.verificationId }, { $set: { expiresAt: ago(1) } });
  assert.equal((await (await as('security')).call('POST', '/gate/movements', { verificationId: v.verificationId })).status, 410);
});

test('gate rules: assignment, authorised gate, direction, unknown and rotated codes', async () => {
  const { id, code } = await issued('employee', { gateId: await gate('STORES') });
  assert.equal((await verify(code)).code, 'WRONG_GATE');
  assert.equal((await (await as('security')).call('POST', '/gate/verify', { gateId: await gate('STORES'), code })).status, 403, 'officer not assigned');
  assert.equal((await verify('GPMS1:forged')).code, 'UNKNOWN');
  await (await as('employee')).ok('POST', `/passes/${id}/qr/rotate`);
  assert.equal((await verify(code, 'STORES', 'security2')).code, 'CODE_REPLACED');
  const other = await issued();
  await move(other.code, {}, 'EXIT');
  assert.equal((await verify(other.code, 'EXIT')).code, 'WRONG_DIRECTION');
});

test('expired, revoked, cancelled and not-yet-valid passes are refused', async () => {
  const a = await issued();
  await setPass(a.id, { validUntil: ago(60) });
  assert.equal((await verify(a.code)).code, 'EXPIRED', 'before the sweep runs');
  await jobs.sweep();
  assert.equal(await status(a.id), 'EXPIRED');
  assert.equal((await verify(a.code)).code, 'EXPIRED');
  const b = await issued();
  assert.equal((await (await as('executive')).call('POST', `/passes/${b.id}/revoke`, { reason: 'x' })).status, 403);
  const v = await verify(b.code);
  await (await as('manager')).ok('POST', `/passes/${b.id}/revoke`, { reason: 'Left early' });
  assert.equal((await verify(b.code)).code, 'REVOKED');
  assert.equal((await (await as('security')).call('POST', '/gate/movements', { verificationId: v.verificationId })).error.code, 'REVOKED', 'revoked between scan and confirm');
  const x = await issued();
  await (await as('employee')).ok('POST', `/passes/${x.id}/cancel`, {});
  assert.equal((await verify(x.code)).code, 'CANCELLED');
  const d = await issued('employee', { startsAt: inMinutes(600), returnDueAt: inMinutes(700) });
  assert.equal((await verify(d.code)).code, 'NOT_YET_VALID');
});

test('material: quantity check, partial returns, completion', async () => {
  const { id, code } = await issued('employee', await material());
  const items = (await (await as('employee')).ok('GET', `/passes/${id}`)).items;
  const q = (a: number, b: number) => ({ items: [{ itemId: items[0].id, quantity: a }, { itemId: items[1].id, quantity: b }] });
  await assert.rejects(move(code, q(9, 1.5)), /must match/);
  await assert.rejects(move(code), /must match/);
  assert.equal((await move(code, q(10, 1.5))).status, 'ACTIVE');
  assert.equal((await move(code, q(4, 0))).status, 'ACTIVE');
  await assert.rejects(move(code, q(7, 0)), /only 6/);
  await assert.rejects(move(code, q(0, 0)), /Enter the quantity/);
  const open = await (await as('manager')).ok('GET', '/reports/returnables');
  assert.deepEqual(open.map((r: any) => r.outstanding).sort(), [1.5, 6]);
  assert.equal((await move(code, q(6, 1.5))).status, 'COMPLETED');
});

test('non-returnable material completes after one movement', async () => {
  const { id, code } = await issued('employee', await material('NON_RETURNABLE', { direction: 'IN', returnDueAt: null, items: [item()] }));
  const i = (await pass(id)).items[0].id;
  const r = await move(code, { items: [{ itemId: i, quantity: 10 }] });
  assert.deepEqual([r.direction, r.status], ['IN', 'COMPLETED']);
});

test('asset sent for repair must come back', async () => {
  const { id, code } = await issued('employee', { type: 'RETURNABLE', reasonId: await reason('RETURNABLE', 'External repair'), party: 'Workshop', responsibleEmployeeId: await employeeId('E1005'), items: [item({ serialNo: 'SN1', condition: 'Worn', quantity: 1 })] });
  const items = [{ itemId: (await pass(id)).items[0].id, quantity: 1 }];
  assert.equal((await move(code, { items })).status, 'ACTIVE');
  assert.equal((await move(code, { items })).status, 'COMPLETED');
});

test('visitor: host approves, check-in with badge, check-out', async () => {
  const visitor = { type: 'VISITOR', reasonId: await reason('VISITOR', 'Meeting'), visitorName: 'A. Perera', company: 'ABC', contact: '0770000000', hostEmployeeId: await employeeId('E1005') };
  const { id, code } = await issued('security', visitor); // walk-in registered at the gate; host is an ordinary employee
  const inn = await move(code, { badgeNo: 'V-12' });
  assert.deepEqual([inn.direction, inn.status], ['IN', 'ACTIVE']);
  const mon = await (await as('security')).ok('GET', '/gate/monitor');
  assert.equal(mon.active.find((x: any) => x.id === id).badgeNo, 'V-12');
  assert.equal((await move(code)).status, 'COMPLETED');
  // A host registering their own visitor goes to their executive instead.
  assert.equal((await approval(await submitted('employee', visitor))).username, 'executive');
});

test('manual lookup by employee number needs an identity check', async () => {
  const { id } = await issued('employee2', { startsAt: inMinutes(2) });
  const s = await as('security'), gateId = await gate('MAIN');
  const found = await s.ok('GET', `/gate/lookup?by=EMPLOYEE_NUMBER&q=E1009&gateId=${gateId}`);
  assert.ok(found.some((p: any) => p.id === id));
  const v = await s.ok('POST', '/gate/verify', { gateId, passId: id });
  assert.equal((await s.call('POST', '/gate/movements', { verificationId: v.verificationId })).status, 422);
  await s.ok('POST', '/gate/movements', { verificationId: v.verificationId, identityChecked: true });
  assert.equal((await c.gate_movements.findOne({ passId: id }))!.method, 'MANUAL');
});

test('overdue return notifies once', async () => {
  const { id, code } = await issued();
  await move(code);
  await setPass(id, { startsAt: ago(3 * 3600), returnDueAt: ago(60) });
  await jobs.sweep();
  await jobs.sweep();
  assert.equal(await c.app_events.countDocuments({ type: 'RETURN_OVERDUE', 'payload.passId': id }), 1);
  assert.equal((await (await as('employee')).ok('GET', `/passes?status=OVERDUE`)).length, 1);
  assert.equal((await move(code)).status, 'COMPLETED', 'a late return is still accepted');
});

test('workflow versions: submitted requests keep their snapshot', async () => {
  const admin = await as('admin'), before = await submitted();
  const role = (await admin.ok('GET', '/roles')).find((r: any) => r.key === 'MANAGER').id;
  const w = await admin.ok('POST', '/workflows', { name: 'Short', passType: 'EMPLOYEE', steps: [{ name: 'Any manager', approverKind: 'ROLE', roleId: role, escalateAfterHours: 1, escalationRoleId: role }] });
  assert.equal(w.version, 2);
  assert.equal((await pass(before)).approvals.length, 2);
  const id = await submitted();
  assert.equal(await status(id), 'PENDING_APPROVAL');
  const a = await approval(id);
  await (await as(a.username)).ok('POST', `/approvals/${a.id}/decision`, { decision: 'APPROVE' });
  assert.equal(await status(id), 'ISSUED');
});

test('drafts: validation, editing, submit once, disabled modules', async () => {
  const u = await as('employee'), id = await draft('employee');
  const bad = await u.call('POST', '/passes', { type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Personal'), purpose: '', startsAt: inMinutes(5) });
  assert.equal(bad.error.details[0].field, 'purpose');
  await u.ok('PUT', `/passes/${id}`, { type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Early departure'), purpose: 'Edited', startsAt: inMinutes(5) });
  const r = await Promise.all([u.call('POST', `/passes/${id}/submit`), u.call('POST', `/passes/${id}/submit`)]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  assert.equal((await u.call('PUT', `/passes/${id}`, { type: 'EMPLOYEE', reasonId: 1, purpose: 'x', startsAt: inMinutes(5), returnDueAt: inMinutes(9) })).status, 409);
  const turn = async (value: boolean) => { await c.system_settings.updateOne({ _id: 'modules.employee' as any }, { $set: { value } }); await settings.loadSettings(); };
  await turn(false);
  assert.equal((await u.call('POST', '/passes', { type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Early departure'), purpose: 'x', startsAt: inMinutes(5) })).status, 422, 'a type that is turned off');
  await turn(true);
});

test('supporting documents are optional, even for a reason that once required one', async () => {
  const r = await reason('EMPLOYEE', 'Temporary exit');
  await c.pass_reasons.updateOne({ _id: r }, { $set: { attachmentRequired: true } });
  try {
    const id = await draft('employee');
    assert.equal((await (await as('employee')).call('POST', `/passes/${id}/submit`)).status, 200);
  } finally { await c.pass_reasons.updateOne({ _id: r }, { $set: { attachmentRequired: false } }); }
});
