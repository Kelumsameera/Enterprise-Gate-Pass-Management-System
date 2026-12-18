// The list of what a person has to do next, and the two new reports.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { ago, approval, as, c, close, draft, gate, issued, move, pass, resetLimits, setPass, submitted } from './helpers.ts';

after(close);
beforeEach(resetLimits);
const steps = async (who = 'employee') => (await (await as(who)).ok('GET', '/dashboard')).next as any[];
const kinds = async (who?: string) => (await steps(who)).map((s) => s.kind);

test('next steps name what the person has to do, the most urgent first', async () => {
  assert.deepEqual(await kinds(), [], 'nothing to do');
  const plain = await draft('employee'), back = await submitted();
  const a = await approval(back);
  await (await as(a.username)).ok('POST', `/approvals/${a.id}/decision`, { decision: 'SEND_BACK', comment: 'Add the address' });
  await (await as('employee')).ok('PUT', '/saved/unfinished', { type: 'VISITOR', version: 0, data: { visitorName: 'Guest' } });
  const out = await issued();
  assert.deepEqual(await kinds(), ['SENT_BACK', 'UNFINISHED', 'DRAFT'], 'a pass that is ready to use is shown elsewhere');
  assert.equal((await steps())[0].note, 'Add the address');
  assert.equal((await steps())[2].passId, plain);

  await move(out.code);
  assert.equal((await kinds()).length, 3, 'outside, with time left');
  await setPass(out.id, { returnDueAt: new Date(Date.now() + 5 * 60_000) });
  assert.deepEqual((await kinds())[1], 'DUE_SOON');
  await setPass(out.id, { returnDueAt: ago(60) });
  assert.deepEqual((await kinds())[0], 'OVERDUE');

  const slow = await submitted(), p = await pass(slow);
  p.approvals[0].activatedAt = ago(5 * 3600);
  await setPass(slow, { approvals: p.approvals });
  assert.ok((await kinds()).includes('APPROVER_LATE'));
  assert.ok(!(await kinds('hr')).length, 'nobody sees the steps of another person');
});

test('approval turnaround counts decided requests only, with late and sent back steps', async () => {
  await c.gate_passes.deleteMany({});
  const { id } = await issued(), p = await pass(id);
  await submitted(); // still waiting
  p.approvals[0].activatedAt = new Date(p.approvals[0].decidedAt.getTime() - 5 * 3600_000); // the limit is 4 hours
  await setPass(id, { submittedAt: new Date(p.approvals.at(-1).decidedAt.getTime() - 6 * 3600_000), approvals: p.approvals });
  const hr = await as('hr'), rows = await hr.ok('GET', '/reports/approval-turnaround');
  assert.equal(rows.length, 1);
  const { department, ...row } = rows[0];
  assert.ok(department);
  assert.deepEqual(row, { type: 'EMPLOYEE', requests: 1, averageHours: 6, longestHours: 6, lateSteps: 1, sentBack: 0, rejected: 0 });
});

test('incidents by gate, only for people who manage incidents', async () => {
  const g = await gate('MAIN'), base = { title: 'Test', description: '', reportedBy: 1, passId: null };
  await c.security_incidents.deleteMany({});
  await c.security_incidents.insertMany([{ _id: 9001, ...base, gateId: g, severity: 'HIGH', status: 'OPEN', createdAt: ago(60) }, { _id: 9002, ...base, gateId: g, severity: 'LOW', status: 'RESOLVED', createdAt: ago(7200), resolvedAt: new Date() }, { _id: 9003, ...base, gateId: null, severity: 'MEDIUM', status: 'OPEN', createdAt: ago(60) }]);
  const admin = await as('admin'), rows = await admin.ok('GET', '/reports/incident-summary?sort=total');
  assert.deepEqual(rows.map((r: any) => [r.total, r.open, r.high, r.medium, r.low, r.averageHours]), [[2, 1, 1, 0, 1, 2], [1, 1, 0, 1, 0, null]]);
  assert.equal(rows[1].gate, 'No gate');
  assert.equal((await (await as('hr')).call('GET', '/reports/incident-summary')).status, 403);
  for (const format of ['csv', 'xlsx', 'pdf']) assert.equal((await admin.raw('GET', `/reports/incident-summary?format=${format}`)).status, 200);
});
