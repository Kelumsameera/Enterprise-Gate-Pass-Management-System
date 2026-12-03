// Copies a small PostgreSQL database with every kind of record. Skipped where no PostgreSQL server is available.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { ownerClient, ownerDb, ownerUri, TEST_DB } from './database.ts';

const server = process.env.TEST_POSTGRES_URL ?? 'postgres://gpms@127.0.0.1:5433/postgres', name = 'gpms_import_test', url = new URL(server);
url.pathname = '/' + name;
const APP_KEY = randomBytes(32).toString('base64'), files = mkdtempSync(join(tmpdir(), 'gpms-import-')), root = new pg.Client({ connectionString: server });
Object.assign(process.env, { NODE_ENV: 'test', MONGODB_URI: ownerUri, APP_KEY, APP_URL: 'http://localhost' });
const available = /@(127\.0\.0\.1|localhost)[:/]/.test(server) && (await root.connect().then(() => true, () => false)), opts = { skip: !available && 'PostgreSQL is not running' };
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/database/import-postgres.ts'), ...args], { encoding: 'utf8', env: { ...process.env, POSTGRES_SOURCE_URL: url.href, POSTGRES_SOURCE_FILES: files, REPORT_DIR: files } });
  return { code: r.status, out: r.stdout + r.stderr };
};

before(async () => {
  if (!available) return;
  await ownerDb.dropDatabase();
  await root.query(`DROP DATABASE IF EXISTS ${name}`);
  await root.query(`CREATE DATABASE ${name}`);
  const { auditHmac, encrypt, hashPassword, sha256 } = await import('../src/utils/crypto.ts');
  const p = new pg.Client({ connectionString: url.href }), dir = resolve(import.meta.dirname, '../legacy-postgres/migrations');
  await p.connect();
  await p.query('CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const f of readdirSync(dir).sort()) { await p.query(readFileSync(join(dir, f), 'utf8')); await p.query("INSERT INTO schema_migrations VALUES ($1, '')", [f]); }
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, 'doc-1'), '%PDF-1.4 original');
  await p.query(`
    INSERT INTO departments (code, name) VALUES ('PROD', 'නිෂ්පාදන Production'), ('WH', 'Warehouse');
    INSERT INTO employees (employee_no, full_name, department_id, joined_on) VALUES ('E1', 'Nimal Perera', 1, '2020-02-03'), ('e2', 'Kamala Silva', 2, NULL);
    INSERT INTO department_supervisors VALUES (1, 'MANAGER', 2);
    INSERT INTO users (username, display_name, employee_id, status, password_hash, email) VALUES ('Nimal', 'Nimal Perera', 1, 'ACTIVE', '${await hashPassword('Own#Password2026')}', 'n@example.com'), ('demo', 'Demo', 2, 'ACTIVE', '${await hashPassword('DevPassword#2026')}', NULL);
    INSERT INTO user_roles VALUES (1, 6), (2, 1), (2, 5);
    INSERT INTO notification_preferences VALUES (1, 'PASS_ISSUED', false);
    INSERT INTO gates (code, name, opens_at, closes_at) VALUES ('MAIN', 'Main', '06:00', '22:00');
    INSERT INTO gate_assignments VALUES (1, 2);
    INSERT INTO gate_passes (pass_no, type, status, requester_id, department_id, reason_id, purpose, first_direction, return_required, starts_at, return_due_at)
      SELECT 'GP-2026-00004' || n, t, 'ACTIVE', 1, 1, r, 'Test', 'OUT', true, now(), now() + interval '2 hours' FROM (VALUES (1, 'EMPLOYEE', 1), (2, 'VISITOR', 7), (3, 'MATERIAL', 12), (4, 'ASSET', 14), (5, 'VEHICLE', 18)) v(n, t, r);
    INSERT INTO employee_pass_details VALUES (1, 1, 'E1', 'Nimal Perera', 'Operator');
    INSERT INTO visitor_pass_details (pass_id, visitor_name, contact_enc, host_employee_id) VALUES (2, 'A. Visitor', '${encrypt('0771234567')}', 1);
    INSERT INTO material_pass_details VALUES (3, 'Supplier Ltd', 'DN-1');
    INSERT INTO asset_pass_details VALUES (4, 'Calibration lab', 1);
    INSERT INTO vehicle_pass_details VALUES (5, 'WP-1234', 'Driver');
    INSERT INTO gate_pass_items (pass_id, line_no, code, description, quantity, uom, returned_qty) VALUES (3, 1, 'M1', 'Mould', 2.5, 'kg', 1.125);
    INSERT INTO pass_approvals (pass_id, workflow_id, step_no, name, approver_kind, status, decided_by, decided_at) VALUES (1, 1, 1, 'Executive approval', 'EXECUTIVE', 'APPROVED', 2, now());
    INSERT INTO approval_assignees VALUES (1, 2);
    INSERT INTO pass_status_history (pass_id, from_status, to_status, actor_id) VALUES (1, NULL, 'DRAFT', 1), (1, 'DRAFT', 'ACTIVE', NULL);
    INSERT INTO qr_tokens (pass_id, token_hash, token_enc) VALUES (1, '${sha256('secret')}', '${encrypt('secret')}');
    INSERT INTO gate_movements (pass_id, sequence_no, gate_id, direction, officer_id, method) VALUES (1, 1, 1, 'OUT', 2, 'QR'), (3, 1, 1, 'OUT', 2, 'MANUAL');
    INSERT INTO gate_movement_items VALUES (2, 1, 2.5);
    INSERT INTO attachments (pass_id, filename, mime, size, storage_key, uploaded_by) VALUES (3, 'note.pdf', 'application/pdf', 17, 'doc-1', 1);
    INSERT INTO app_events (type, payload, user_ids, processed_at) VALUES ('PASS_ISSUED', '{"passId": 1}', '{1,2}', now());
    INSERT INTO notifications (event_id, user_id, type, title, body) VALUES (1, 1, 'PASS_ISSUED', 'Issued', 'Ready');
    INSERT INTO notification_deliveries (notification_id, channel, status) VALUES (1, 'EMAIL', 'NOT_CONFIGURED');
    INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, after) VALUES (1, 'pass.create', 'gate_pass', '1', '{"a": 1}'), (2, 'gate.exit', 'gate_pass', '1', NULL);`);
  let hash = '';
  const body = "concat_ws('|', l.id, coalesce(l.actor_id::text,''), l.action, l.entity_type, coalesce(l.entity_id,''), coalesce(l.before::text,''), coalesce(l.after::text,''), coalesce(l.request_id,''), coalesce(l.ip,''), extract(epoch from l.created_at))";
  for (const r of (await p.query(`SELECT id, ${body} body FROM audit_logs l ORDER BY id`)).rows) await p.query('INSERT INTO audit_seals VALUES ($1, $1, $2)', [r.id, (hash = auditHmac(hash + '|' + r.body))]);
  await p.end();
});
after(async () => {
  if (available) await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.end().catch(() => {});
  await (await import('../src/database/db.ts')).client.close();
  await ownerClient.close();
});

test('a dry run and an unnamed target write nothing', opts, async () => {
  const dry = run('--dry-run');
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /nothing was written/);
  assert.match(run().out, /Nothing was copied/);
  assert.deepEqual(await ownerDb.listCollections().toArray(), []);
});

test('everything arrives, keeps its ids and is compared', opts, async () => {
  const r = run('--target', TEST_DB, '--suspend-demo-accounts');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /copied and compared/);
  const get = (c: string, _id: any) => ownerDb.collection(c).findOne({ _id });
  const nimal = (await get('users', 1))!, demo = (await get('users', 2))!, p = (await get('gate_passes', 1))!, m = (await get('gate_passes', 3))!;
  assert.deepEqual([nimal.nameKey, nimal.status, nimal.roleIds, nimal.emailPreferences], ['nimal', 'ACTIVE', [6], { PASS_ISSUED: false }]);
  assert.deepEqual([demo.status, demo.passwordHash], ['SUSPENDED', null]);
  assert.deepEqual([p.title, p.approvals[0].assignees, p.approvals[0].nameSi, p.history.length, p.movementCount, p.qr.length], ['Nimal Perera', [2], 'විධායක අනුමැතිය', 2, 1, 1]);
  assert.ok(p.approvals[0].decidedAt instanceof Date && p.firstMovementAt instanceof Date);
  assert.deepEqual([m.items[0].quantity, m.items[0].returnedQty, m.material.party], [2.5, 1.125, 'Supplier Ltd']);
  assert.deepEqual((await ownerDb.collection('gate_passes').find().sort({ _id: 1 }).toArray()).map((x) => x.title), ['Nimal Perera', 'A. Visitor', 'Supplier Ltd', 'Calibration lab', 'WP-1234']);
  const { files: bucket } = await import('../src/services/files.ts');
  assert.equal(Buffer.concat(await bucket.openDownloadStream((await get('attachments', 1))!.fileId).toArray()).toString(), '%PDF-1.4 original');
  assert.deepEqual([(await get('counters', 'gate_pass_numbers'))!.n, (await get('counters', 'employees'))!.n], [45, 2]);
  assert.equal((await ownerDb.collection('audit_logs').findOne({ action: 'system.migrated' }))!.after.oldAuditRecords, 2);
  assert.match(run('--target', TEST_DB).out, /already received this data/);
});

test('an interrupted copy continues, and a changed original is copied again', opts, async () => {
  const state = { _id: 'postgres_import' as any }, done = ownerDb.collection('database_migrations');
  await ownerDb.collection('audit_seals').deleteMany({});
  await ownerDb.collection('audit_logs').deleteMany({ action: 'system.migrated' });
  await ownerDb.collection('gate_passes').deleteMany({ _id: { $gt: 2 as any } });
  await done.updateOne(state, { $set: { last: { departments: 2, employees: 2, users: 2, gate_passes: 2 } }, $unset: { finishedAt: 1 } });
  const again = run('--target', TEST_DB, '--suspend-demo-accounts');
  assert.equal(again.code, 0, again.out);
  assert.equal(await ownerDb.collection('gate_passes').countDocuments(), 5);

  const p = new pg.Client({ connectionString: url.href });
  await p.connect();
  await p.query("UPDATE gate_passes SET purpose = 'Changed', updated_at = now() WHERE id = 1");
  await p.end();
  await ownerDb.collection('audit_seals').deleteMany({});
  await ownerDb.collection('audit_logs').deleteMany({ action: 'system.migrated' });
  await done.updateOne(state, { $set: { last: { gate_passes: 5 } }, $unset: { finishedAt: 1 } });
  const changed = run('--target', TEST_DB, '--suspend-demo-accounts');
  assert.equal(changed.code, 0, changed.out);
  assert.equal((await ownerDb.collection('gate_passes').findOne({ _id: 1 as any }))!.purpose, 'Changed');
});

test('a damaged file, a wrong key and a database in use stop the copy', opts, async () => {
  writeFileSync(join(files, 'doc-1'), 'x');
  assert.match(run('--dry-run').out, /PROBLEM: 1 uploaded files are missing or damaged/);
  writeFileSync(join(files, 'doc-1'), '%PDF-1.4 original');
  const key = process.env.APP_KEY;
  process.env.APP_KEY = randomBytes(32).toString('base64');
  assert.match(run('--dry-run').out, /APP_KEY does not open the encrypted data/);
  process.env.APP_KEY = key;
  await ownerDb.collection('database_migrations').deleteOne({ _id: 'postgres_import' as any });
  assert.match(run('--target', TEST_DB).out, /already has accounts or gate passes/);
});
