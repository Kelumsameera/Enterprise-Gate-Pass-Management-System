// Response times with a large history. Usage: node backend/tests/measure.ts  (erases the test database)
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { as, c, Client, close, issued, move, owner, pass as load, resetLimits, verify } from './helpers.ts';

const PASSES = Number(process.argv[2] ?? 200_000), PEOPLE = 2000, OFFICERS = 10, DAY = 86_400_000;
// History is made from one real completed pass, spread over people, departments and time.
const model = await issued();
await move(model.code);
await move(model.code);
const doc = await load(model.id), moves = await c.gate_movements.find({ passId: model.id }).sort({ sequenceNo: 1 }).toArray(), departments = (await c.departments.find().toArray()).map((d) => d._id);
const [worker, guard, emp] = [await c.users.findOne({ username: 'employee' }), await c.users.findOne({ username: 'security' }), await c.employees.findOne({ employeeNo: 'E1005' })] as any[];
const fill = async (name: string, total: number, make: (i: number) => object[]) => {
  for (let i = 0; i < total; i += 5000) await owner.collection<any>(name).insertMany(Array.from({ length: Math.min(5000, total - i) }, (_, k) => make(i + k)).flat(), { ordered: false });
};
const dept = (i: number) => departments[i % departments.length], FIRST = 1_000_000;
await fill('employees', 50_000, (i) => [{ ...emp, _id: FIRST + i, employeeNo: 'X' + i, noKey: 'X' + i, fullName: 'Employee ' + i, departmentId: dept(i) }]);
await fill('users', PEOPLE, (i) => [{ ...worker, _id: FIRST + i, username: 'person' + i, nameKey: 'person' + i, displayName: 'Employee ' + i, employeeId: FIRST + i }]);
await fill('users', OFFICERS, (i) => [{ ...guard, _id: FIRST + PEOPLE + i, username: 'guard' + i, nameKey: 'guard' + i, employeeId: null }]);
await owner.collection('gates').updateMany({}, { $push: { officerIds: { $each: Array.from({ length: OFFICERS }, (_, i) => FIRST + PEOPLE + i) } } } as any);
const span = (i: number) => new Date(Date.now() - DAY - i * 120_000);
await fill('gate_passes', PASSES, (i) => {
  const at = span(i), e = i % PEOPLE, shift = (v: any): any => (v instanceof Date ? new Date(v.getTime() - doc.createdAt.getTime() + at.getTime()) : Array.isArray(v) ? v.map(shift) : v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x)])) : v);
  return [{ ...shift(doc), _id: FIRST + i, passNo: 'GP-OLD-' + i, requesterId: FIRST + e, departmentId: dept(e), title: 'Employee ' + e, employee: { ...doc.employee, employeeId: FIRST + e, employeeNo: 'X' + e, fullName: 'Employee ' + e },
    qr: doc.qr.map((q: any) => ({ ...q, hash: randomBytes(32).toString('hex') })) }];
});
await fill('gate_movements', PASSES, (i) => moves.map((m, k) => ({ ...m, _id: FIRST + i * 2 + k, passId: FIRST + i, passNo: 'GP-OLD-' + i, departmentId: dept(i % PEOPLE), occurredAt: new Date(span(i).getTime() + k * 1_800_000) })));
await fill('audit_logs', PASSES, (i) => [{ _id: -1 - i, actorId: FIRST + (i % PEOPLE), action: 'pass.submit', entityType: 'gate_pass', entityId: String(FIRST + i), before: null, after: null, requestId: null, ip: null, createdAt: span(i) }]);
const pass = await issued();
const table: Record<string, object> = {};
/** Runs fn `total` times, `parallel` at once. Any error counts as a failure instead of stopping the run. */
async function run(name: string, fn: (i: number) => Promise<unknown>, total = 40, parallel = 1) {
  resetLimits();
  const ms: number[] = [], errors: string[] = [], began = performance.now();
  let next = 0;
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (next < total) {
      const i = next++, t = performance.now();
      try { await fn(i); ms.push(performance.now() - t); } catch (e) { errors.push((e as Error).message); }
    }
  }));
  const seconds = (performance.now() - began) / 1000;
  ms.sort((a, b) => a - b);
  table[name] = { median_ms: Math.round(ms[ms.length >> 1]), p95_ms: Math.round(ms[Math.floor(ms.length * 0.95)]), per_second: Math.round(ms.length / seconds), failed: `${errors.length}/${total}` };
  if (errors.length) console.log(name, 'first error:', errors[0]);
}
const get = (user: string, path: string) => async () => {
  const r = await (await as(user)).raw('GET', path);
  await r.arrayBuffer();
  if (!r.ok) throw new Error(`${path} ${r.status}`);
};
for (let i = 0; i < OFFICERS; i++) await as('guard' + i);
const officer = (i: number) => 'guard' + (i % OFFICERS);
await run('QR verification', (i) => verify(pass.code, 'MAIN', officer(i)));
await run('QR verification, 20 at once', (i) => verify(pass.code, 'MAIN', officer(i)), 400, 20);
await run('Manager dashboard', get('manager', '/dashboard'));
await run('Gate monitor', get('security', '/gate/monitor'));
await run('Pass list', get('hr', '/passes'));
await run('Pass search', get('hr', '/passes?q=Employee%20777'));
await run('Pass list, 50 at once', get('hr', '/passes'), 200, 50);
await run('Pass detail', get('employee', `/passes/${pass.id}`));
await run('Employee list', get('hr', '/employees'));
await run('Employee search', get('hr', '/employees?q=777'));
await run('Audit list', get('admin', '/audit'));
const month = (d: number) => new Date(Date.now() - d * DAY).toISOString().slice(0, 10);
await run('Movement report, 30 days', get('hr', `/reports/movements?from=${month(30)}`), 20);
await run('Movement report, all dates', get('hr', '/reports/movements'), 10);
await run('Department report, all dates', get('hr', '/reports/departments'), 10);
await run('Excel export, 30 days', get('hr', `/reports/movements?from=${month(30)}&format=xlsx`), 5);

// 200 separate sign-ins, each opening its dashboard.
const clients = Array.from({ length: 200 }, () => new Client());
await run('Sign-in, 20 at once', async (i) => { resetLimits(); const r = await clients[i].login('person' + i); if (!r.ok) throw new Error('sign-in ' + r.status); }, 200, 20);
await run('Dashboard, 200 sessions at once', (i) => clients[i % 200].ok('GET', '/dashboard'), 1000, 200);

// Movements on separate passes, then 20 officers' requests racing for one pass.
const passes: string[] = [];
for (let i = 0; i < 100; i++) { resetLimits(); passes.push((await issued()).code); }
await run('Scan and record an exit, 20 at once', async (i) => {
  const v = await verify(passes[i], 'MAIN', officer(i));
  if (!v.ok) throw new Error(v.code);
  await (await as(officer(i))).ok('POST', '/gate/movements', { verificationId: v.verificationId });
}, 100, 20);
const before = await c.gate_movements.countDocuments({ passId: pass.id });
const checks = await Promise.all(Array.from({ length: 20 }, (_, i) => verify(pass.code, 'MAIN', officer(i))));
const race = await Promise.all(checks.map(async (v, i) => (await as(officer(i))).call('POST', '/gate/movements', { verificationId: v.verificationId })));
console.table(table);
console.log(`20 simultaneous exits on one pass: ${race.filter((r) => r.status < 300).length} accepted, ${await c.gate_movements.countDocuments({ passId: pass.id }) - before} recorded`);
console.log(`Memory ${Math.round(process.memoryUsage().rss / 1e6)} MB (API and test client). CPU time ${Math.round(process.cpuUsage().user / 1e6)} s.`);
console.log(`${os.cpus()[0].model.trim()}, ${os.cpus().length} threads, ${Math.round(os.totalmem() / 2 ** 30)} GB, ${os.type()} ${os.release()}, Node ${process.version}, MongoDB ${(await owner.admin().serverInfo()).version}`);
await close();
process.exit();
