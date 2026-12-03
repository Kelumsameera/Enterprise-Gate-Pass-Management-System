// Copies the original PostgreSQL database into an empty MongoDB database. PostgreSQL is only ever read.
// npm run db:migrate:dry-run                                  reads and checks everything, writes nothing
// npm run db:migrate -- --target <MongoDB database name>      copies, then compares both sides
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import pg from 'pg';
import { config } from '../config/config.ts';
import { files, store } from '../services/files.ts';
import { newUser } from '../services/access.ts';
import { audit, sealAudit, unsealed, verifyAudit } from '../services/audit.ts';
import { auditHmac, decrypt, verifyPassword } from '../utils/crypto.ts';
import { c, client, database, db, type Name } from './db.ts';
import { migrate } from './migrate.ts';
import { REASONS, STEP_NAMES, TEMPLATES } from './reference.ts';

const { values: arg } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, target: { type: 'string' }, 'authorised-by': { type: 'string' }, 'allow-missing-files': { type: 'boolean' }, 'suspend-demo-accounts': { type: 'boolean' } } });
const suspendDemo = config.NODE_ENV === 'production' || !!arg['suspend-demo-accounts'];
const stop = (message: string): never => { throw new Error(message); };
const DEMO_PASSWORD = 'DevPassword#2026', BATCH = 500;

// Numbers instead of text for bigint and numeric; dates and times stay as written.
pg.types.setTypeParser(20, Number);
pg.types.setTypeParser(1700, Number);
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1083, (v) => v.slice(0, 5));
pg.types.setTypeParser(1016 as any, (v: string) => v.slice(1, -1).split(',').filter(Boolean).map(Number));
const camel = (s: string) => s.replace(/_(\w)/g, (_, x) => x.toUpperCase());
/** Column names to field names. Times inside JSON arrive as text and become dates again. */
const keys = (r: any): any => Object.fromEntries(Object.entries(r).map(([k, v]) => [camel(k), typeof v === 'string' && /_at$|^at$/.test(k) && /^\d{4}-\d\d-\d\dT/.test(v) ? new Date(v) : v]));
const byLevel = (s: any) => ({ EXECUTIVE: s?.EXECUTIVE ?? null, MANAGER: s?.MANAGER ?? null });
const list = (sql: string, order: string, as: string) => `coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY ${order}) FROM (${sql}) s), '[]') ${as}`;
const ids = (column: string, from: string) => `coalesce((SELECT jsonb_agg(${column} ORDER BY ${column}) FROM ${from}), '[]')`;
const stepSi = (name: string) => Object.values(STEP_NAMES).find(([en]) => en === name)?.[1] ?? null;

const problems: string[] = [], notes: string[] = [];
const demo: string[] = [];
interface Table { key?: string; select: string; map: (r: any) => any }
const plain = (table: string, map: Table['map'] = (r) => r): Table => ({ select: `SELECT t.* FROM ${table} t`, map });
const TABLES: Partial<Record<Name, Table>> = {
  departments: { select: 'SELECT t.*, (SELECT jsonb_object_agg(level, supervisor_id) FROM department_supervisors s WHERE s.department_id = t.id) supervisors FROM departments t', map: (r) => ({ ...r, nameSi: null, supervisors: byLevel(r.supervisors) }) },
  employees: { select: 'SELECT t.*, (SELECT jsonb_object_agg(level, supervisor_id) FROM employee_supervisors s WHERE s.employee_id = t.id) supervisors FROM employees t', map: (r) => ({ ...r, noKey: r.employeeNo.toUpperCase(), supervisors: byLevel(r.supervisors) }) },
  roles: { select: `SELECT t.*, ${ids('permission_key', 'role_permissions WHERE role_id = t.id')} permissions FROM roles t`, map: (r) => r },
  users: { select: `SELECT t.*, ${ids('role_id', 'user_roles WHERE user_id = t.id')} role_ids, ${ids('department_id', 'user_departments WHERE user_id = t.id')} department_ids,
      coalesce((SELECT jsonb_object_agg(event_type, email) FROM notification_preferences p WHERE p.user_id = t.id), '{}') email_preferences FROM users t`,
    // Everyone can read the demonstration password in the README, so such accounts arrive switched off.
    map: (r) => newUser(suspendDemo && demo.includes(r.username) ? { ...r, status: 'SUSPENDED', passwordHash: null } : r) },
  gates: { select: `SELECT t.*, ${ids('user_id', 'gate_assignments WHERE gate_id = t.id')} officer_ids FROM gates t`, map: (r) => ({ ...r, nameSi: null }) },
  pass_reasons: plain('pass_reasons', (r) => ({ ...r, nameSi: REASONS.find((x) => x[0] === r.passType && x[1] === r.name)?.[2] ?? null })),
  workflows: { select: `SELECT t.*, ${list('SELECT * FROM workflow_steps WHERE workflow_id = t.id', 'step_no', 'steps')} FROM workflow_definitions t`,
    map: (r) => ({ ...r, steps: r.steps.map(keys).map(({ workflowId: _w, stepNo: _n, ...s }: any) => ({ ...s, nameSi: stepSi(s.name) })) }) },
  notification_templates: { key: 'event_type', select: 'SELECT * FROM notification_templates t', map: (r) => { const x = TEMPLATES.find((y) => y[0] === r.eventType); return { _id: r.eventType, title: r.title, body: r.body, titleSi: x?.[3] ?? r.title, bodySi: x?.[4] ?? r.body, emailEnabled: r.emailEnabled }; } },
  system_settings: { key: 'key', select: 'SELECT * FROM system_settings t', map: ({ key, ...r }) => ({ _id: key, ...r }) },
  retention_policies: { key: 'category', select: 'SELECT * FROM retention_policies t', map: ({ category, ...r }) => ({ _id: category, ...r }) },
  approval_delegations: plain('approval_delegations'),
  gate_passes: {
    select: `SELECT t.*, e.employee, v.visitor, m.material, a.asset, w.vehicle, ${list('SELECT * FROM gate_pass_items WHERE pass_id = t.id', 'line_no', 'items')},
      ${list(`SELECT p.*, ${ids('user_id', 'approval_assignees WHERE approval_id = p.id')} assignees FROM pass_approvals p WHERE pass_id = t.id`, 'step_no', 'approvals')},
      ${list('SELECT id, from_status, to_status, created_at, actor_id, note FROM pass_status_history WHERE pass_id = t.id', 'id', 'history')},
      ${list('SELECT id, token_hash, token_enc, created_at, revoked_at FROM qr_tokens WHERE pass_id = t.id', 'id', 'qr')},
      ${list('SELECT sequence_no, occurred_at, gate_id FROM gate_movements WHERE pass_id = t.id', 'sequence_no', 'moves')} FROM gate_passes t
      LEFT JOIN LATERAL (SELECT to_jsonb(x) employee FROM employee_pass_details x WHERE x.pass_id = t.id) e ON true LEFT JOIN LATERAL (SELECT to_jsonb(x) visitor FROM visitor_pass_details x WHERE x.pass_id = t.id) v ON true
      LEFT JOIN LATERAL (SELECT to_jsonb(x) material FROM material_pass_details x WHERE x.pass_id = t.id) m ON true LEFT JOIN LATERAL (SELECT to_jsonb(x) asset FROM asset_pass_details x WHERE x.pass_id = t.id) a ON true
      LEFT JOIN LATERAL (SELECT to_jsonb(x) vehicle FROM vehicle_pass_details x WHERE x.pass_id = t.id) w ON true`,
    map: ({ employee, visitor, material, asset, vehicle, moves, ...r }) => {
      const own = (d: any) => { const { passId: _p, ...x } = keys(d); return x; }, detail = Object.entries({ employee, visitor, material, asset, vehicle }).filter(([, d]) => d).map(([k, d]) => [k, own(d)]);
      const m = moves.map(keys);
      return { ...r, ...Object.fromEntries(detail), title: employee?.full_name ?? visitor?.visitor_name ?? material?.party ?? asset?.destination ?? vehicle?.registration_no ?? r.passNo,
        items: r.items.map(own), approvals: r.approvals.map((a: any) => ({ ...own(a), nameSi: stepSi(a.name) })), history: r.history.map(keys).map((h: any) => ({ from: h.fromStatus, to: h.toStatus, at: h.createdAt, actorId: h.actorId, note: h.note })),
        qr: r.qr.map(keys).map((q: any) => ({ hash: q.tokenHash, enc: q.tokenEnc, createdAt: q.createdAt, revokedAt: q.revokedAt })),
        movementCount: m.length, firstMovementAt: m[0]?.occurredAt ?? null, lastMovementAt: m.at(-1)?.occurredAt ?? null, firstGateId: m[0]?.gateId ?? null };
    },
  },
  gate_movements: { select: `SELECT t.*, p.pass_no, p.type, p.department_id, ${list('SELECT item_id, quantity FROM gate_movement_items WHERE movement_id = t.id', 'item_id', 'items')} FROM gate_movements t JOIN gate_passes p ON p.id = t.pass_id`, map: (r) => ({ ...r, items: r.items.map(keys) }) },
  security_incidents: plain('security_incidents'),
  legal_holds: plain('legal_holds'),
  app_events: plain('app_events'),
  notifications: { select: "SELECT t.*, (SELECT to_jsonb(d) FROM notification_deliveries d WHERE d.notification_id = t.id AND d.channel = 'EMAIL') email FROM notifications t",
    map: (r) => { const { status, attempts, nextAttemptAt, lastError, sentAt } = keys(r.email ?? {}); return { ...r, titleSi: r.title, bodySi: r.body, email: r.email && { status, attempts, nextAttemptAt, lastError, sentAt } }; } },
  attachments: plain('attachments'),
  audit_logs: plain('audit_logs'),
};
const SOURCE: Partial<Record<Name, string>> = { workflows: 'workflow_definitions' };
const tableOf = (n: Name) => SOURCE[n] ?? n;

async function run() {
  const dry = !!arg['dry-run'], url = process.env.POSTGRES_SOURCE_URL || process.env.DATABASE_URL || stop('Set POSTGRES_SOURCE_URL to the original PostgreSQL database.');
  const folder = resolve(import.meta.dirname, '../../..', process.env.POSTGRES_SOURCE_FILES || process.env.STORAGE_DIR || 'storage');
  const local = /@?(127\.0\.0\.1|localhost)[:/]/.test(config.MONGODB_URI);
  if (!dry && arg.target !== config.dbName) stop(`Nothing was copied. To write to ${config.dbName}, add: --target ${config.dbName}`);
  if (!dry && !local && !arg['authorised-by']) stop('This MongoDB server is not on this computer. Company records leave this computer, so name who approved it: --authorised-by "name, date"');

  const source = new pg.Client({ connectionString: url });
  await source.connect();
  const q = async (text: string, params: unknown[] = []) => (await source.query(text, params)).rows;
  try {
    // One consistent view, and PostgreSQL itself refuses any write.
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const names = Object.keys(TABLES) as Name[], counts: Record<string, number> = {};
    for (const n of names) counts[n] = (await q(`SELECT count(*) n FROM ${tableOf(n)}`))[0].n;
    const [{ id: version }] = await q("SELECT md5(current_database() || (SELECT min(applied_at)::text FROM schema_migrations) || (SELECT count(*) || coalesce(max(updated_at)::text, '') FROM gate_passes) || (SELECT coalesce(max(id), 0) FROM audit_logs)) id");

    // The same APP_KEY must open the encrypted fields and the audit chain.
    const [sample] = await q('SELECT token_enc FROM qr_tokens LIMIT 1');
    try { if (sample) decrypt(sample.token_enc); } catch { problems.push('APP_KEY does not open the encrypted data. Use the APP_KEY of the original system.'); }
    const oldChain = await checkOldAudit(q);
    if (!oldChain.ok) problems.push(`The original audit chain is already broken at record ${oldChain.brokenAt}. Investigate before copying.`);
    for (const u of await q('SELECT username, password_hash FROM users WHERE password_hash IS NOT NULL')) if (await verifyPassword(DEMO_PASSWORD, u.password_hash)) demo.push(u.username);
    if (demo.length) notes.push(`${demo.length} accounts use the demonstration password: ${demo.join(', ')}. ${suspendDemo ? 'They are copied as suspended, without a password.' : 'They stay active in this development database.'}`);
    for (const [label, text] of [['usernames', 'SELECT lower(username) FROM users'], ['employee numbers', 'SELECT upper(employee_no) FROM employees'], ['pass numbers', 'SELECT pass_no FROM gate_passes'], ['QR codes', 'SELECT token_hash FROM qr_tokens']])
      for (const d of await q(`SELECT x v, count(*) n FROM (${text}) t(x) GROUP BY x HAVING count(*) > 1 LIMIT 20`)) problems.push(`Duplicate ${label}: ${d.v} (${d.n} times)`);
    const missing: number[] = [];
    for (const a of await q('SELECT id, storage_key, size FROM attachments')) if ((await readFile(join(folder, a.storage_key)).catch(() => null))?.length !== a.size) missing.push(a.id);
    if (missing.length) (arg['allow-missing-files'] ? notes : problems).push(`${missing.length} uploaded files are missing or damaged in ${folder} (attachments ${missing.slice(0, 10).join(', ')}).`);

    const read = (n: Name, after: unknown, size = BATCH) => { const t = TABLES[n]!, k = t.key ?? 'id'; return q(`SELECT * FROM (${t.select}) t WHERE $1::text IS NULL OR ${k} > ${t.key ? '$1::text' : '$1::text::bigint'} ORDER BY ${k} LIMIT ${size}`, [after]); };
    const convert = (n: Name, r: any) => { const { id, ...x } = keys(r); return TABLES[n]!.map(id === undefined ? x : { _id: id, ...x }); };

    if (dry) {
      for (const n of names) for (let after: unknown = null; ;) { const rows = await read(n, after); for (const r of rows) convert(n, r); if (rows.length < BATCH) break; after = rows.at(-1)![TABLES[n]!.key ?? 'id']; }
      return { mode: 'dry run, nothing was written', source: counts, oldAuditRecords: oldChain.checked };
    }
    if (problems.length) return { mode: 'stopped before copying', source: counts };

    // --- Target -------------------------------------------------------------
    await migrate(false);
    const mark = { _id: 'postgres_import' as any }, state = await c.database_migrations.findOne(mark);
    if (state?.finishedAt) stop(`${config.dbName} already received this data on ${state.finishedAt.toISOString()}. Nothing was changed.`);
    if (!state && ((await c.users.findOne()) || (await c.gate_passes.findOne()))) stop(`${config.dbName} already has accounts or gate passes. Nothing was changed.`);
    if (!state) {
      // Default roles and reasons made by db:init would clash with the original ones. No one can have used them yet.
      for (const n of ['roles', 'pass_reasons', 'workflows'] as const) await c[n].deleteMany({});
      await c.database_migrations.insertOne({ ...mark, version, last: {} });
    }
    // Continue where an interrupted copy stopped, unless the original changed in the meantime.
    const last: Record<string, any> = state?.version === version ? state.last : {};
    if (state && state.version !== version) { notes.push('The original data changed since the interrupted copy, so everything was copied again.'); await c.database_migrations.updateOne(mark, { $set: { version, last: {} } }); }
    for (const n of names) {
      const key = TABLES[n]!.key ?? 'id';
      for (let after = last[n] ?? null; ;) {
        const rows = await read(n, after);
        if (!rows.length) break;
        const docs = rows.map((r) => convert(n, r));
        if (n === 'attachments') for (const d of docs) {
          const { storageKey, ...rest } = d, known = await c.attachments.findOne({ _id: d._id });
          for (const k of Object.keys(d)) delete d[k];
          Object.assign(d, rest, { fileId: known?.fileId ?? (missing.includes(rest._id) ? null : await store(await readFile(join(folder, storageKey)))) });
        }
        await c[n].bulkWrite(docs.map((replacement) => ({ replaceOne: { filter: { _id: replacement._id }, replacement, upsert: true } })), { ordered: false });
        after = rows.at(-1)![key];
        await c.database_migrations.updateOne(mark, { $set: { [`last.${n}`]: after } });
      }
      console.log(`${n}: ${counts[n]}`);
    }
    const max = async (n: string, value: number) => c.counters.updateOne({ _id: n }, { $max: { n: value } }, { upsert: true });
    for (const n of names) if (!TABLES[n]!.key) await max(n, (await q(`SELECT coalesce(max(id), 0) n FROM ${tableOf(n)}`))[0].n);
    await max('pass_approvals', (await q('SELECT coalesce(max(id), 0) n FROM pass_approvals'))[0].n);
    await max('gate_pass_numbers', (await q("SELECT coalesce(max(split_part(pass_no, '-', 3)::bigint), 0) n FROM gate_passes"))[0].n);
    await migrate(true, ['003_old_passes']); // adds reference data the original did not have yet

    // --- Compare -------------------------------------------------------------
    const target: Record<string, number> = {}, same = (label: string, a: unknown, b: unknown) => { if (!isDeepStrictEqual(a, b)) problems.push(`${label} differ: PostgreSQL ${JSON.stringify(a)}, MongoDB ${JSON.stringify(b)}`); };
    for (const n of names) {
      target[n] = await c[n].countDocuments();
      if (['system_settings', 'notification_templates', 'retention_policies', 'roles', 'pass_reasons', 'workflows'].includes(n) ? target[n] < counts[n] : target[n] !== counts[n]) problems.push(`${n}: ${counts[n]} in PostgreSQL, ${target[n]} in MongoDB`);
    }
    const group = async (n: Name, f: string) => Object.fromEntries((await c[n].aggregate([{ $group: { _id: `$${f}`, n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray()).map((x) => [x._id, x.n]));
    for (const [n, f, col] of [['gate_passes', 'status', 'status'], ['gate_passes', 'type', 'type'], ['gate_movements', 'direction', 'direction']] as const)
      same(`${n} by ${f}`, Object.fromEntries((await q(`SELECT ${col} k, count(*) n FROM ${n} GROUP BY 1 ORDER BY 1`)).map((x) => [x.k, x.n])), await group(n, f));
    const [sum] = await c.gate_passes.aggregate([{ $unwind: '$items' }, { $group: { _id: null, q: { $sum: '$items.quantity' }, r: { $sum: '$items.returnedQty' } } }]).toArray(), [was] = await q('SELECT coalesce(sum(quantity), 0) q, coalesce(sum(returned_qty), 0) r FROM gate_pass_items');
    same('Item quantities', [was.q, was.r].map((x) => x.toFixed(3)), [sum?.q ?? 0, sum?.r ?? 0].map((x) => x.toFixed(3)));
    for (const n of ['gate_passes', 'gate_movements', 'users', 'employees'] as const) for (const r of await q(`SELECT * FROM (${TABLES[n]!.select}) t ORDER BY md5(id::text) LIMIT 300`)) {
      const want = convert(n, r), got = await c[n].findOne({ _id: r.id });
      if (!isDeepStrictEqual(JSON.parse(JSON.stringify(want)), JSON.parse(JSON.stringify(got)))) problems.push(`${n} ${r.id} is not identical after copying`);
    }
    for (const [n, f, to] of [['gate_passes', 'requesterId', 'users'], ['gate_passes', 'departmentId', 'departments'], ['gate_movements', 'passId', 'gate_passes'], ['gate_movements', 'gateId', 'gates'], ['employees', 'departmentId', 'departments']] as const) {
      const [bad] = await c[n].aggregate([{ $group: { _id: `$${f}` } }, { $lookup: { from: to, localField: '_id', foreignField: '_id', as: 'x', pipeline: [{ $project: { _id: 1 } }] } }, { $match: { x: { $size: 0 } } }, { $count: 'n' }]).toArray();
      if (bad) problems.push(`${bad.n} values of ${n}.${f} point to nothing in ${to}`);
    }
    for (const a of await c.attachments.find({ fileId: { $ne: null } }).toArray()) if ((await files.find({ _id: a.fileId }).next())?.length !== a.size) problems.push(`The file of attachment ${a._id} is not complete`);
    if (problems.length) return { mode: 'copied, but the two sides differ. Do not use this database yet.', source: counts, target };

    // The chain covers the exact stored text, which differs per database. The old result is written into the new chain.
    await audit(db, null, 'system.migrated', 'system', null, { from: 'PostgreSQL', approvedBy: arg['authorised-by'] ?? null, oldAuditRecords: oldChain.checked, oldFinalSeal: oldChain.seal, counts });
    while ((await unsealed(1)).length) await sealAudit();
    const chain = await verifyAudit();
    if (!chain.ok) problems.push('The new audit chain could not be verified.');
    await migrate(); // gives old passes their official types, after both sides were compared
    await c.database_migrations.updateOne(mark, { $set: { finishedAt: new Date() }, $unset: { last: 1 } });
    return { mode: 'copied and compared', source: counts, target, auditRecordsSealed: chain.checked };
  } finally { await source.query('ROLLBACK').catch(() => {}); await source.end(); }
}

/** Recomputes the original keyed hash chain with the original rules. */
async function checkOldAudit(q: (text: string, params?: unknown[]) => Promise<any[]>) {
  const body = "concat_ws('|', l.id, coalesce(l.actor_id::text,''), l.action, l.entity_type, coalesce(l.entity_id,''), coalesce(l.before::text,''), coalesce(l.after::text,''), coalesce(l.request_id,''), coalesce(l.ip,''), extract(epoch from l.created_at))";
  const [anchor] = await q('SELECT seq, hash FROM audit_anchors ORDER BY seq DESC LIMIT 1');
  let seal = anchor?.hash ?? '', after = anchor?.seq ?? 0, checked = 0;
  for (;;) {
    const rows = await q(`SELECT s.seq, s.hash, l.id, ${body} body FROM audit_seals s LEFT JOIN audit_logs l ON l.id = s.log_id WHERE s.seq > $1 ORDER BY s.seq LIMIT 5000`, [after]);
    if (!rows.length) return { ok: true, checked, seal };
    for (const r of rows) {
      seal = auditHmac(seal + '|' + r.body);
      if (r.seq !== after + 1 || r.hash !== seal) return { ok: false, checked, seal, brokenAt: r.id };
      after = r.seq;
      checked++;
    }
  }
}

try {
  const report = { at: new Date().toISOString(), database: database.databaseName, ...(await run()), notes, problems };
  const dir = resolve(import.meta.dirname, '../../..', process.env.REPORT_DIR ?? 'archives');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `postgres-import-${report.at.replace(/\D/g, '').slice(0, 14)}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.table(Object.fromEntries(Object.entries(report.source as object).map(([k, v]) => [k, { PostgreSQL: v, MongoDB: (report as any).target?.[k] ?? '' }])));
  console.log([report.mode, ...notes.map((n) => 'Note: ' + n), ...problems.map((p) => 'PROBLEM: ' + p), `Report: ${file}`].join('\n'));
  if (problems.length) process.exitCode = 1;
} catch (e: any) { console.error(e.message); process.exitCode = 1; }
await client.close();
