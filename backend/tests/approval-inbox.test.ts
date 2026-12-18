// The approval inbox: sending back for correction, filters and times, and passing late requests on.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { ago, approval, as, c, close, inMinutes, jobs, pass, reason, resetLimits, setPass, settings, status, submitted } from './helpers.ts';

after(close);
beforeEach(resetLimits);
const decide = async (who: string, id: number, body: object) => (await as(who)).call('POST', `/approvals/${id}/decision`, body);
const edited = async (purpose: string) => ({ type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Temporary exit'), purpose, startsAt: inMinutes(10), returnDueAt: inMinutes(100) });

test('a request sent back is corrected, submitted again and decided again at every level', async () => {
  const u = await as('employee'), id = await submitted('employee', { purpose: 'Unclear' }), before = await pass(id), first = await approval(id);
  assert.equal((await decide(first.username, first.id, { decision: 'SEND_BACK' })).status, 422, 'what to correct is mandatory');
  assert.equal((await decide('executive2', first.id, { decision: 'SEND_BACK', comment: 'x' })).status, 403, 'only the assigned approver');
  const sent = await decide(first.username, first.id, { decision: 'SEND_BACK', comment: 'Name the bank' });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.status, 'DRAFT');

  const p = await pass(id);
  assert.deepEqual(p.approvals.map((a: any) => a.status), ['SENT_BACK', 'VOID']);
  assert.equal(p.closedReason, null, 'the request is not closed');
  assert.equal((await decide(first.username, first.id, { decision: 'APPROVE' })).error.code, 'ALREADY_DECIDED');
  assert.equal((await (await as(first.username)).call('GET', `/passes/${id}`)).status, 404, 'a draft is private to its requester');
  const mine = await u.ok('GET', `/passes/${id}`);
  assert.equal(mine.sentBack.note, 'Name the bank');
  assert.equal(mine.actions.edit, true);
  while (await jobs.processEvents());
  const told = (await u.ok('GET', '/notifications?category=approvals&pageSize=100')).find((n: any) => n.type === 'PASS_SENT_BACK');
  assert.match(told.body, /Name the bank/);

  await u.ok('PUT', `/passes/${id}`, await edited('People\'s Bank'));
  await u.ok('POST', `/passes/${id}/submit`);
  const again = await pass(id), second = await approval(id);
  assert.equal(again.passNo, before.passNo, 'the same request');
  assert.equal(again.sentBack, null);
  assert.deepEqual(again.approvals.map((a: any) => [a.round, a.status]), [[1, 'SENT_BACK'], [1, 'VOID'], [2, 'PENDING'], [2, 'WAITING']]);
  assert.equal(again.approvals[0].comment, 'Name the bank', 'the earlier decision stays');
  assert.ok(again.history.length > before.history.length);
  assert.notEqual(second.id, first.id);
  assert.equal((await decide(first.username, first.id, { decision: 'APPROVE' })).status, 409, 'an old link decides nothing');
  assert.equal((await decide(second.username, second.id, { decision: 'APPROVE' })).status, 200);
  assert.equal(await status(id), 'PENDING_MANAGER');
});

test('sent back by the second level, the first level decides again, also with different approvers required', async () => {
  const on = async (value: boolean) => { await c.system_settings.updateOne({ _id: 'approval.distinct_approvers' as any }, { $set: { value } }); await settings.loadSettings(); };
  const old = settings.getSettings()['approval.distinct_approvers'];
  await on(true);
  try {
    const id = await submitted(), e = await approval(id);
    await decide(e.username, e.id, { decision: 'APPROVE' });
    const m = await approval(id);
    assert.equal((await decide(m.username, m.id, { decision: 'SEND_BACK', comment: 'Wrong time' })).status, 200);
    await (await as('employee')).ok('POST', `/passes/${id}/submit`);
    const e2 = await approval(id);
    assert.equal(e2.username, e.username, 'starts at the first level');
    assert.equal((await decide(e2.username, e2.id, { decision: 'APPROVE' })).status, 200, 'a decision of the earlier round does not block this one');
    const m2 = await approval(id);
    assert.equal((await decide(m2.username, m2.id, { decision: 'APPROVE' })).data.status, 'ISSUED');
    assert.equal((await pass(id)).qr.length, 1);
  } finally { await on(old); }
});

test('a request sent back can be withdrawn, and two decisions at once count once', async () => {
  const u = await as('employee'), id = await submitted(), a = await approval(id);
  const r = await Promise.all([decide(a.username, a.id, { decision: 'SEND_BACK', comment: 'Fix it' }), decide(a.username, a.id, { decision: 'APPROVE' })]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  if ((await status(id)) !== 'DRAFT') { const m = await approval(id); await decide(m.username, m.id, { decision: 'SEND_BACK', comment: 'Fix it' }); }
  await u.ok('POST', `/passes/${id}/cancel`, { reason: 'Not needed' });
  assert.equal(await status(id), 'CANCELLED');
});

test('the inbox counts, filters and orders by the time left', async () => {
  const id = await submitted('employee', { purpose: 'Inbox alpha' }), late = await submitted('employee', { purpose: 'Inbox beta' }), { username } = await approval(id), boss = await as(username);
  const hours = (await pass(late)).approvals[0].remindAfterHours;
  await setPass(late, { 'approvals.0.activatedAt': ago((hours + 1) * 3600), validUntil: new Date(inMinutes(600)) });
  const all = await boss.call('GET', '/approvals?pageSize=100');
  assert.equal(all.data[0].passId, late, 'the most urgent first');
  assert.equal(all.meta.counts.all, all.meta.total);
  assert.equal(all.meta.counts.late, 1);
  assert.deepEqual(all.meta.types, ['EMPLOYEE']);
  assert.equal(all.meta.departments.length, 1);
  const one = all.data.find((r: any) => r.passId === id), a = (await pass(id));
  assert.equal(new Date(one.dueAt).getTime(), Math.min(a.approvals[0].activatedAt.getTime() + hours * 3600_000, a.validUntil.getTime()), 'never after the request closes by itself');
  const only = await boss.call('GET', '/approvals?show=late');
  assert.deepEqual(only.data.map((r: any) => r.passId), [late]);
  assert.equal(only.meta.total, 1);
  assert.equal(only.meta.counts.all, all.meta.counts.all, 'the counts do not follow the filter');
  assert.deepEqual((await boss.ok('GET', '/approvals?q=inbox%20alpha')).map((r: any) => r.passId), [id]);
  assert.equal((await boss.ok('GET', '/approvals?type=VISITOR')).length, 0);
  assert.equal((await boss.ok('GET', `/approvals?departmentId=${all.meta.departments[0].id}&pageSize=100`)).length, all.meta.total);
  assert.equal((await boss.ok('GET', '/approvals?departmentId=999999')).length, 0);
  assert.equal((await boss.call('GET', '/approvals?show=everything')).status, 422);
  const none = await (await as('employee2')).call('GET', '/approvals');
  assert.deepEqual([none.data.length, none.meta.counts], [0, { all: 0, late: 0, escalated: 0 }], 'nothing of other people');
});

test('a late request is passed on once, only to people who may decide', async () => {
  const role = async (key: string) => (await c.roles.findOne({ key }))!._id;
  const overdue = async (escalationRoleId: number) => {
    const id = await submitted();
    await setPass(id, { 'approvals.0.activatedAt': ago(2 * 3600), 'approvals.0.escalateAfterHours': 1, 'approvals.0.escalationRoleId': escalationRoleId, validUntil: new Date(inMinutes(600)) });
    return id;
  };
  const id = await overdue(await role('GENERAL_MANAGER')), wrong = await overdue(await role('EMPLOYEE')), was = (await pass(wrong)).approvals[0].assignees;
  await jobs.sweep();
  await jobs.sweep();
  const a = (await pass(id)).approvals[0];
  assert.ok(a.escalatedAt);
  const gm = await as('gm'), r = await gm.call('GET', '/approvals?show=escalated');
  assert.deepEqual(r.data.map((x: any) => x.passId), [id]);
  assert.equal(r.meta.counts.escalated, 1);
  assert.equal(await c.app_events.countDocuments({ type: 'APPROVAL_REQUIRED', 'payload.passId': id }), 2, 'once when submitted, once when passed on');
  assert.deepEqual((await pass(wrong)).approvals[0].assignees, was, 'a role that may not decide is not asked');
  assert.equal((await decide('gm', a.id, { decision: 'APPROVE' })).status, 200);
});
