// The preview of who decides a request must be the same as what submitting does.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { as, c, close, employeeId, pass, resetLimits, settings, setUser, submitted, draft } from './helpers.ts';

after(close);
beforeEach(resetLimits);
const names = async (ids: number[]) => Promise.all(ids.map(async (_id) => (await c.users.findOne({ _id }))!.displayName));
const real = async (id: number) => Promise.all((await pass(id)).approvals.map(async (a: any) => ({ name: a.name, people: await names(a.assignees) })));
const preview = async (who: string, query: string) => (await (await as(who)).ok('GET', `/approval-route?${query}`)).steps;

test('the preview names the same people as submitting does, for every way a route is found', async () => {
  assert.deepEqual(await preview('employee', 'type=EMPLOYEE'), await real(await submitted()));

  const boss = await employeeId('E1003'); // on behalf of an approver
  const onBehalf = await preview('hr', `type=EMPLOYEE&employeeId=${boss}`);
  assert.deepEqual(onBehalf, await real(await submitted('hr', { employeeId: boss })));
  assert.ok(onBehalf.every((s: any) => s.people.length));

  const visit = async (who: string, host: number) => submitted(who, { type: 'VISITOR', reasonId: (await c.pass_reasons.findOne({ passType: 'VISITOR', isActive: true }))!._id, purpose: 'Meeting', visitorName: 'Guest', hostEmployeeId: host });
  for (const host of [boss, (await as('employee')).me.employeeId ?? (await c.users.findOne({ username: 'employee' }))!.employeeId]) {
    assert.deepEqual(await preview('employee', `type=VISITOR&hostEmployeeId=${host}`), await real(await visit('employee', host)), 'host ' + host);
  }
  const goods = await preview('employee', 'type=RETURNABLE');
  assert.deepEqual(goods.map((s: any) => s.name), ['Executive approval', 'Manager approval', 'General Manager approval']);
  assert.deepEqual(goods.at(-1).people, ['Dev General Manager']);
});

test('with different approvers required, the preview skips a person who already decides', async () => {
  const set = async (value: boolean) => { await c.system_settings.updateOne({ _id: 'approval.distinct_approvers' as any }, { $set: { value } }); await settings.loadSettings(); };
  const old = settings.getSettings()['approval.distinct_approvers'];
  try { for (const on of [true, false]) { await set(on); assert.deepEqual(await preview('employee', 'type=EMPLOYEE'), await real(await submitted())); } } finally { await set(old); }
});

test('a step without anyone is shown, and submitting it is still refused', async () => {
  await setUser('gm', { status: 'SUSPENDED' });
  try {
    const steps = await preview('employee', 'type=SHIPMENT');
    assert.deepEqual(steps.at(-1), { name: 'General Manager approval', people: [] });
    assert.ok(steps[0].people.length, 'the other steps are still shown');
  } finally { await setUser('gm', { status: 'ACTIVE' }); }

  await setUser('manager', { status: 'SUSPENDED' });
  try {
    const empty = (await preview('employee', 'type=EMPLOYEE')).some((s: any) => !s.people.length), id = await draft('employee');
    const r = await (await as('employee')).call('POST', `/passes/${id}/submit`);
    assert.equal(r.status >= 400, empty, 'the preview and submitting agree');
  } finally { await setUser('manager', { status: 'ACTIVE' }); }
});

test('the preview changes nothing and respects permissions', async () => {
  const u = await as('employee'), before = await c.gate_passes.countDocuments();
  assert.equal((await u.call('GET', `/approval-route?type=EMPLOYEE&employeeId=${await employeeId('E1009')}`)).status, 403, 'not for a colleague');
  assert.equal((await u.call('GET', '/approval-route?type=VISITOR')).status, 422, 'a visitor needs a host');
  assert.equal((await u.call('GET', '/approval-route?type=TEMPORARY_GUARDROOM')).status, 422);
  assert.equal((await (await as('security')).call('GET', '/approval-route?type=SHIPMENT')).status, 403);
  assert.equal(await c.gate_passes.countDocuments(), before);
});
