// My Profile, central settings and the protection of the last Super Admin. Also the upgrade of old records.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { after, test } from 'node:test';
import { ownerUri } from './database.ts';
import { as, c, close, draft, employeeId, owner, pass, png, reason, settings, username } from './helpers.ts';

after(close);
test('every role sees and edits its own profile, and nothing else', async () => {
  for (const u of ['admin', 'hr', 'manager', 'executive', 'security', 'employee']) {
    const me = await as(u), p = await me.ok('GET', '/profile');
    assert.equal(p.username, u);
    await me.ok('PATCH', '/profile', { displayName: `${p.displayName} K`, phone: '077 123 4567', version: p.version });
    assert.deepEqual([(await me.ok('GET', '/profile')).displayName, (await me.ok('GET', '/profile')).phone], [`${p.displayName} K`, '077 123 4567']);
    assert.equal((await me.call('PATCH', '/profile', { displayName: 'old page', phone: '', version: p.version })).status, 409, 'a change made elsewhere is not overwritten');
    for (const extra of [{ roleIds: [1] }, { employeeNo: 'E1' }, { departmentId: 1 }, { userId: 1 }, { username: 'x' }, { email: 'a@b.lk' }, { status: 'ACTIVE' }])
      assert.equal((await me.call('PATCH', '/profile', { displayName: 'x', phone: '', version: p.version + 1, ...extra })).status, 422, JSON.stringify(extra));
  }
  assert.equal((await (await as('employee')).call('POST', '/profile/email', { email: 'new@example.test', password: 'wrong' })).status, 422);
});

test('profile photo: cleaned, private, replaced and removed', async () => {
  const me = await as('employee'), photo = png(20, 30);
  for (const bad of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), Buffer.from('%PDF-1.4 not a photo'), photo.subarray(0, 60), png(5000, 1)]) assert.equal((await me.call('PUT', '/profile/photo', bad)).status, 422);
  const { id } = await me.ok('PUT', '/profile/photo', photo), file = Buffer.from(await (await me.raw('GET', `/attachments/${id}`)).arrayBuffer());
  assert.ok(file.length > 50 && !/GPS|secret|script/.test(file.toString('latin1')), 'metadata and hidden data are gone');
  assert.equal((await me.ok('GET', '/auth/me')).photoId, id);
  assert.equal((await (await as('employee2')).call('GET', `/attachments/${id}`)).status, 404, 'other employees cannot open it');
  assert.equal((await (await as('security')).raw('GET', `/attachments/${id}`)).status, 200);
  const second = await me.ok('PUT', '/profile/photo', photo);
  assert.equal((await me.call('GET', `/attachments/${id}`)).status, 404);
  await me.ok('DELETE', '/profile/photo');
  assert.deepEqual([(await me.call('GET', `/attachments/${second.id}`)).status, (await me.ok('GET', '/profile')).photoId], [404, null]);
});

test('settings: version check, reason in the audit log, no rights for others', async () => {
  const admin = await as('admin'), a = await admin.ok('GET', '/settings');
  assert.equal((await (await as('hr')).call('PUT', '/settings', { version: a.version, values: {} })).status, 403);
  const save = (n: number) => admin.call('PUT', '/settings', { version: a.version, reason: 'Policy 7', values: { 'pass.early_minutes': n } });
  const both = await Promise.all([save(31), save(32)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [204, 409], 'two administrators cannot overwrite each other');
  const log = await c.audit_logs.findOne({ action: 'settings.update' }, { sort: { _id: -1 } });
  assert.deepEqual([log!.after.reason, log!.before['pass.early_minutes']], ['Policy 7', 60]);
  await settings.loadSettings();
  await admin.ok('PUT', '/branding/logo', png(40, 40));
  assert.equal((await fetch((await import('./helpers.ts')).base() + '/branding/logo')).headers.get('content-type'), 'image/png');
});

test('the last active Super Admin cannot be removed', async () => {
  const admin = await as('admin'), roles = await admin.ok('GET', '/roles'), role = (k: string) => roles.find((r: any) => r.key === k).id;
  // Another administrator with every right, but not the Super Admin role.
  const { id: full } = await admin.ok('POST', '/roles', { name: 'Full rights', description: '', permissions: roles.find((r: any) => r.key === 'SUPER_ADMIN').permissions });
  const hr = (await c.users.findOne({ username: 'hr' }))!, target = (await c.users.findOne({ username: 'admin' }))!;
  await c.users.updateOne({ _id: hr._id }, { $set: { roleIds: [full] } });
  const other = await as('hr');
  assert.equal((await other.call('POST', `/users/${target._id}/status`, { status: 'SUSPENDED' })).error.code, 'LAST_SUPER_ADMIN');
  assert.equal((await other.call('PUT', `/users/${target._id}`, { username: 'admin', displayName: 'A', roleIds: [role('EMPLOYEE')] })).error.code, 'LAST_SUPER_ADMIN');
  assert.equal(await username(target._id), 'admin');
});

test('old material, asset and vehicle passes keep everything and get an official type where it is clear', async () => {
  const base = await pass(await draft('employee', { type: 'RETURNABLE', reasonId: await reason('RETURNABLE', 'Other'), party: 'x', responsibleEmployeeId: await employeeId('E1005'), items: [{ code: 'A', description: 'B', quantity: 2, uom: 'pcs' }] }));
  const old = (n: number, over: object) => { const { _id, details, vehicleNo, vehicleKey, responsibleEmployeeId, linkedPassId, qr, ...rest } = base; void [_id, details, vehicleNo, vehicleKey, responsibleEmployeeId, linkedPassId]; return { ...rest, qr, _id: 900_000 + n, passNo: `GP-2025-00000${n}`, status: 'COMPLETED', ...over }; };
  await c.gate_passes.insertMany([
    old(1, { type: 'MATERIAL', returnRequired: true, returnDueAt: new Date(), material: { party: 'ABC', referenceNo: 'D1' } }), old(2, { type: 'ASSET', returnRequired: false, returnDueAt: null, asset: { destination: 'Lab', responsibleEmployeeId: 5 } }),
    old(3, { type: 'MATERIAL', returnRequired: true, returnDueAt: null, material: { party: 'Unclear', referenceNo: '' } }), old(4, { type: 'VEHICLE', returnRequired: true, returnDueAt: new Date(), vehicle: { registrationNo: 'WP 1', driverName: 'D', transportCompany: 'T', vehicleType: '', referenceNo: '' } })]);
  const before = await owner.collection('gate_passes').findOne({ _id: 900_001 as any });
  await owner.collection('database_migrations').deleteOne({ _id: '003_old_passes' as any });
  const r = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/database/migrate.ts')], { encoding: 'utf8', env: { ...process.env, MONGODB_URI: ownerUri } });
  assert.match(r.stdout, /1 returnable, 1 non-returnable, 1 need an administrator's decision, 1 vehicle/, r.stderr);
  const a = await pass(900_001), d = await pass(900_004);
  assert.deepEqual([a.type, a.legacyType, a.passNo, a.createdAt, a.history, a.material, a.details.party], ['RETURNABLE', 'MATERIAL', before!.passNo, before!.createdAt, before!.history, before!.material, 'ABC']);
  assert.deepEqual([d.vehicleKey, d.meter, d.oldMileage], ['WP1', undefined, true], 'no reading is invented');
  const admin = await as('admin');
  assert.equal((await admin.ok('GET', '/passes?status=REVIEW')).length, 1);
  assert.equal((await admin.ok('GET', '/passes/900003')).type, 'MATERIAL');
  await admin.ok('POST', '/passes/900003/classify', { type: 'NON_RETURNABLE' });
  assert.deepEqual([(await pass(900_003)).type, (await pass(900_003)).legacyType], ['NON_RETURNABLE', 'MATERIAL']);
});
