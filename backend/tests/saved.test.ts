// Unfinished requests, templates and report filters that people keep for themselves.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { as, c, close, draft, inMinutes, reason, resetLimits, status } from './helpers.ts';

after(close);
beforeEach(resetLimits);
const get = async (who: string, query: string) => (await as(who)).ok('GET', '/saved?' + query);
const keep = async (who: string, over: object) => (await as(who)).call('PUT', '/saved/unfinished', { type: 'VISITOR', version: 0, data: { visitorName: 'Guest', contact: '0770000001' }, ...over });

test('an unfinished request is kept without a pass number, encrypted, and only for its owner', async () => {
  const passes = await c.gate_passes.countDocuments();
  const first = await keep('employee', { data: { visitorName: 'Guest', contact: '0770000001', hack: 'x' } });
  assert.equal(first.status, 200);
  assert.equal(await c.gate_passes.countDocuments(), passes, 'nothing is requested yet');
  const [found] = await get('employee', 'kind=DRAFT&type=VISITOR');
  assert.deepEqual(found.data, { visitorName: 'Guest', contact: '0770000001' }, 'only questions of the form are kept');
  assert.ok(!JSON.stringify(await c.saved_items.findOne({ _id: found.id })).includes('0770000001'), 'not readable in the database');
  assert.deepEqual(await get('manager', 'kind=DRAFT&type=VISITOR'), []);
  assert.equal((await (await as('manager')).call('DELETE', `/saved/${found.id}`)).status, 404);

  assert.equal((await keep('employee', { version: 0 })).status, 409, 'a second window starts from the saved one');
  assert.equal((await keep('employee', { version: first.data.version, data: { visitorName: 'Second' } })).data.version, 2);
  assert.equal((await keep('employee', { version: first.data.version, data: { visitorName: 'Old window' } })).status, 409);
  assert.equal((await get('employee', 'kind=DRAFT&type=VISITOR'))[0].data.visitorName, 'Second');
  assert.equal((await keep('employee', { type: 'RETURNABLE', data: { purpose: 'x'.repeat(70_000) } })).status, 422);
  assert.equal((await keep('security', { type: 'SHIPMENT' })).status, 403);
});

test('saving the pass forgets the unfinished copy, also while a draft is edited', async () => {
  const u = await as('employee'), body = { type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Temporary exit'), purpose: 'Bank visit', startsAt: inMinutes(5), returnDueAt: inMinutes(90) };
  assert.equal((await keep('employee', { type: 'EMPLOYEE', data: { purpose: 'Bank' } })).status, 200);
  assert.equal((await u.call('POST', '/passes', { ...body, returnDueAt: null, clientKey: crypto.randomUUID() })).status, 422);
  assert.equal((await get('employee', 'kind=DRAFT&type=EMPLOYEE')).length, 1, 'a refused request keeps the copy');
  const { id } = await u.ok('POST', '/passes', { ...body, clientKey: crypto.randomUUID() });
  assert.equal((await get('employee', 'kind=DRAFT&type=EMPLOYEE')).length, 0);

  assert.equal((await keep('employee', { type: 'EMPLOYEE', passId: id, data: { purpose: 'Changed' } })).status, 200);
  assert.equal((await keep('hr', { type: 'EMPLOYEE', passId: id })).status, 404, 'not for a pass of somebody else');
  await u.ok('PUT', `/passes/${id}`, body);
  assert.equal((await get('employee', `kind=DRAFT&type=EMPLOYEE&passId=${id}`)).length, 0);
  await u.ok('POST', `/passes/${id}/submit`);
  assert.notEqual(await status(id), 'DRAFT');
  assert.equal((await keep('employee', { type: 'EMPLOYEE', passId: id })).status, 404, 'a submitted pass takes no more changes');
});

test('templates and report filters have their own names and limits', async () => {
  const u = await as('employee'), template = { kind: 'TEMPLATE', type: 'RETURNABLE', name: 'Repair', data: { purpose: 'Repair', party: 'Courier', items: [{ description: 'Pump' }] } };
  const { id } = await u.ok('POST', '/saved', template);
  assert.equal((await u.call('POST', '/saved', template)).status, 422, 'the name is taken');
  assert.deepEqual((await get('employee', 'kind=TEMPLATE&type=RETURNABLE'))[0].data, template.data);
  assert.equal((await u.call('POST', '/saved', { ...template, type: 'TEMPORARY_GUARDROOM' })).status, 422);
  assert.equal((await u.call('POST', '/saved', { kind: 'REPORT', type: 'movements', name: 'Mine', data: {} })).status, 403, 'reports need their own right');
  await draft('employee');
  assert.equal((await get('employee', 'kind=TEMPLATE')).length, 1, 'templates stay after a pass is saved');
  for (let i = 1; i < 20; i++) await u.ok('POST', '/saved', { ...template, name: 'T' + i });
  assert.equal((await u.call('POST', '/saved', { ...template, name: 'One more' })).status, 422);
  await u.ok('DELETE', `/saved/${id}`);
  assert.equal((await get('employee', 'kind=TEMPLATE')).length, 19);

  const hr = await as('hr');
  await hr.ok('POST', '/saved', { kind: 'REPORT', type: 'movements', name: 'Last week', data: { period: '6', gateId: 1, page: 4 } });
  assert.deepEqual((await get('hr', 'kind=REPORT'))[0].data, { period: '6', gateId: 1 });
});
