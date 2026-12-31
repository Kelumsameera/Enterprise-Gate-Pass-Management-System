// What approving an account writes to the employee record, workflows chosen for one employee, and the time really spent outside.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { timeAway } from '../../shared/domain.ts';
import { ago, as, base, c, close, employeeId, inMinutes, issued, move, owner, pass, resetLimits, setPass, submitted, verify } from './helpers.ts';
import { fillFromRegistrations } from '../src/database/migrate.ts';

after(close);
beforeEach(resetLimits);
const add = async (employeeNo: string, over: object = {}) => (await (await as('hr')).ok('POST', '/employees', { employeeNo, fullName: 'Dev ' + employeeNo, departmentId: (await c.departments.findOne({ code: 'PROD' }))!._id, ...over })).id as number;
const ask = async (employeeNo: string) => {
  const r = await fetch(base() + '/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ employeeNo, fullName: 'Dev ' + employeeNo, phone: '077 123 4567', email: `${employeeNo}@example.test`, password: 'A-long-password-1' }) });
  assert.equal(r.status, 200);
  return (await (await as('hr')).ok('GET', '/registrations')).find((x: any) => x.employeeNo === employeeNo).id as number;
};
const choices = async () => (await as('hr')).ok('GET', '/workflows/choices');
const steps = async (id: number) => (await pass(id)).approvals.map((a: any) => a.approverKind);

test('approving an account fills the empty contact fields of the employee and sets the chosen workflow', async () => {
  const hr = await as('hr'), empty = await add('E3001'), full = await add('E3002', { phone: '011 000 0000', email: 'hr@example.test' }), [w] = await choices();
  await hr.ok('POST', `/registrations/${await ask('E3001')}/approve`, { employeeId: empty, username: 'E3001', workflowId: w.id });
  await hr.ok('POST', `/registrations/${await ask('E3002')}/approve`, { employeeId: full, username: 'E3002' });
  const read = async (_id: number) => { const e = (await c.employees.findOne({ _id }))!; return [e.phone, e.email, e.workflowId]; };
  assert.deepEqual(await read(empty), ['077 123 4567', 'e3001@example.test', w.id]);
  assert.deepEqual(await read(full), ['011 000 0000', 'hr@example.test', null], 'what HR entered stays');
  const bad = await add('E3003'), request = await ask('E3003');
  assert.equal((await hr.call('POST', `/registrations/${request}/approve`, { employeeId: bad, username: 'E3003', workflowId: 999_999 })).status, 422);
  assert.equal((await c.account_requests.findOne({ _id: request }))!.status, 'PENDING', 'nothing is half done');
});

test('accounts approved before get their details too, and running it again changes nothing', async () => {
  const id = await employeeId('E3001');
  await c.employees.updateOne({ _id: id }, { $set: { phone: null, email: 'kept@example.test' } });
  for (let i = 0; i < 2; i++) await fillFromRegistrations();
  const e = (await c.employees.findOne({ _id: id }))!;
  assert.deepEqual([e.phone, e.email], ['077 123 4567', 'kept@example.test']);
});

test('a workflow chosen for one employee decides only their route, and falls back when it is removed', async () => {
  const admin = await as('admin'), hr = await as('hr'), mine = await employeeId('E1005');
  const row = (await hr.ok('GET', '/employees?q=E1005'))[0];
  const body = (workflowId: number | null) => ({ ...row, supervisors: { EXECUTIVE: row.supervisors.EXECUTIVE?.id, MANAGER: row.supervisors.MANAGER?.id }, workflowId });
  const usual = await steps(await submitted());
  assert.deepEqual(usual, ['EXECUTIVE', 'MANAGER']);

  assert.deepEqual((await choices()).map((x: any) => x.name), ['Executive approval only', 'Manager approval only']);
  const step = { name: 'Manager approval', approverKind: 'MANAGER' };
  const made = await admin.ok('POST', '/workflows', { name: 'Short', passType: 'EMPLOYEE', forEmployees: true, steps: [step] });
  const choice = (await choices()).find((x: any) => x.name === 'Short');
  assert.deepEqual(choice.steps, ['Manager approval']);
  assert.equal((await hr.call('PUT', `/employees/${mine}`, body(999_999))).status, 422);
  await hr.ok('PUT', `/employees/${mine}`, body(choice.id));
  assert.equal((await hr.ok('GET', '/employees?q=E1005'))[0].workflowId, choice.id);

  const id = await submitted();
  assert.deepEqual(await steps(id), ['MANAGER']);
  assert.equal((await (await as('employee')).ok('GET', '/approval-route?type=EMPLOYEE')).steps.length, 1, 'the preview agrees');
  assert.deepEqual(await steps(await submitted('employee2')), usual, 'nobody else changes');

  // A new version keeps the employees who have it.
  const next = await admin.ok('POST', '/workflows', { name: 'Short', passType: 'EMPLOYEE', choiceId: choice.id, steps: [{ name: 'Executive approval', approverKind: 'EXECUTIVE' }] });
  assert.deepEqual([made.version, next.version], [1, 2]);
  assert.deepEqual(await steps(await submitted()), ['EXECUTIVE']);
  assert.deepEqual(await steps(id), ['MANAGER'], 'a submitted request keeps its steps');

  await admin.ok('DELETE', `/workflows/${next.id}`);
  assert.equal((await c.employees.findOne({ _id: mine }))!.workflowId, null);
  assert.deepEqual(await steps(await submitted()), usual);
  assert.equal((await admin.call('POST', '/workflows', { name: 'x', passType: 'VEHICLE', forEmployees: true, steps: [step] })).status, 422);
  assert.equal((await admin.call('POST', '/workflows', { name: 'x', passType: 'EMPLOYEE', choiceId: 999_999, steps: [step] })).status, 404);
  assert.equal((await (await as('employee')).call('GET', '/workflows/choices')).status, 403);
  assert.ok(!(await owner.collection('workflows').indexes()).some((i) => i.name === 'passType_1_departmentId_1'));
});

test('time outside counts from when the person really left, while they are out and after they return', async () => {
  const { id, code } = await issued('employee', { startsAt: inMinutes(5), returnDueAt: inMinutes(65) }), u = await as('employee');
  assert.equal(timeAway(await u.ok('GET', `/passes/${id}`), Date.now()), null, 'nothing before the exit');
  await move(code);
  // Planned 10:00 to 11:00, left 40 minutes late, outside for 90 minutes so far.
  await setPass(id, { startsAt: ago(130 * 60), returnDueAt: ago(70 * 60), firstMovementAt: ago(90 * 60 + 5), lastMovementAt: ago(90 * 60 + 5) });
  const out = timeAway(await u.ok('GET', `/passes/${id}`), Date.now())!;
  assert.deepEqual([out.running, out.backAt, out.minutes, out.planned, out.leftLate, out.backLate], [true, null, 90, 60, 39, 70]);
  const seen = await verify(code);
  assert.equal(timeAway(seen.pass, Date.now())!.minutes, 90, 'the officer sees it too');
  const report = async () => (await (await as('hr')).ok('GET', '/reports/time-outside?pageSize=100')).find((r: any) => r.passNo === seen.pass.passNo);
  assert.deepEqual([(await report()).minutes, (await report()).backAt], [90, null]);

  await move(code);
  const back = timeAway((await u.ok('GET', '/passes?mine=true')).find((p: any) => p.id === id), Date.now() + 3600_000)!;
  assert.deepEqual([back.running, back.minutes], [false, 90], 'stops at the return');
  assert.equal((await report()).status === 'COMPLETED' && (await report()).minutes, 90);
});

test('without a recorded return there is no invented time', () => {
  const p = { type: 'EMPLOYEE', returnRequired: true, movementCount: 1, startsAt: ago(600), returnDueAt: ago(0), firstMovementAt: ago(500), lastMovementAt: ago(500) };
  assert.equal(timeAway({ ...p, status: 'REVOKED' }, Date.now())!.minutes, null);
  assert.equal(timeAway({ ...p, status: 'ACTIVE', type: 'RETURNABLE' }, Date.now()), null);
});
