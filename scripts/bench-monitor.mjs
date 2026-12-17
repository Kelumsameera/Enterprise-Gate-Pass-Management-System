// Times the V1 and V2 live-monitor queries on the LOCAL dev database (npm run db:dev) with many active passes.
// Usage: node scripts/bench-monitor.mjs [count]. Needs one ACTIVE pass to copy. Removes the records it adds.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { MongoClient } = createRequire(new URL('../backend/package.json', import.meta.url))('mongodb');
const uri = readFileSync(process.env.LOCALAPPDATA + '/gpms-dev-mongo/uri.txt', 'utf8').trim();
const client = await MongoClient.connect(uri), db = client.db('GatePassesManagementSystem_dev'), passes = db.collection('gate_passes');
const N = Number(process.argv[2] ?? 5000), base = 9_000_000, template = await passes.findOne({ status: 'ACTIVE' });
if (!template) throw new Error('no active pass to copy');
await passes.deleteMany({ _id: { $gte: base, $lt: base + 100000 } });
const now = Date.now(), types = ['EMPLOYEE', 'VISITOR', 'VEHICLE', 'RETURNABLE'];
for (let i = 0; i < N; i += 1000) await passes.insertMany(Array.from({ length: Math.min(1000, N - i) }, (_, j) => { const k = i + j; return { ...template, _id: base + k, passNo: `BENCH${k}`, type: types[k % 4], details: { ownership: k % 8 === 2 ? 'HIRED_VEHICLE' : 'COMPANY_VEHICLE' }, qr: [], returnRequired: true, returnDueAt: new Date(now + (k % 3 === 0 ? -3600_000 : 3600_000)) }; }));
const join = (from, local, as, field = 'name') => [{ $lookup: { from, localField: local, foreignField: '_id', as: '_j', pipeline: [{ $project: { _id: 0, v: '$' + field } }] } }, { $set: { [as]: { $ifNull: [{ $first: '$_j.v' }, null] } } }, { $unset: '_j' }];
const project = { $project: { passNo: 1, type: 1, title: 1, returnDueAt: 1, gateName: 1, departmentName: 1, ownership: '$details.ownership' } };
const scope = { status: 'ACTIVE', firstGateId: { $in: [template.firstGateId] } };
const time = async (fn, runs = 7) => { await fn(); const t = []; for (let r = 0; r < runs; r++) { const s = performance.now(); await fn(); t.push(performance.now() - s); } t.sort((a, b) => a - b); return Math.round(t[Math.floor(runs / 2)] * 10) / 10; };
const before = async () => { const rows = await passes.aggregate([{ $match: scope }, { $set: { due: { $ifNull: ['$returnDueAt', new Date('9999-01-01')] } } }, { $sort: { due: 1 } }, { $limit: 500 }, ...join('gates', 'firstGateId', 'gateName'), ...join('departments', 'departmentId', 'departmentName'), project]).toArray(); return { rows: rows.length, overdueSeen: rows.filter((r) => r.returnDueAt < new Date()).length }; };
const when = (...all) => ({ $sum: { $cond: [{ $and: all }, 1, 0] } }), eq = (f, v) => ({ $eq: ['$' + f, v] });
const after = async () => { const [rows, total, [counts]] = await Promise.all([
  passes.aggregate([{ $match: scope }, { $set: { due: { $ifNull: ['$returnDueAt', new Date('9999-01-01')] } } }, { $sort: { due: 1, _id: 1 } }, { $skip: 0 }, { $limit: 50 }, ...join('gates', 'firstGateId', 'gateName'), ...join('departments', 'departmentId', 'departmentName'), project], { allowDiskUse: true }).toArray(),
  passes.countDocuments(scope),
  passes.aggregate([{ $match: scope }, { $group: { _id: null, all: { $sum: 1 }, employeesOutside: when(eq('type', 'EMPLOYEE')), overdue: when(eq('returnRequired', true), { $lt: ['$returnDueAt', new Date()] }) } }]).toArray()]); return { rows: rows.length, total, overdue: counts.overdue }; };
const truth = await passes.countDocuments({ ...scope, returnRequired: true, returnDueAt: { $lt: new Date() } });
const b = await before(), a = await after();
const result = { activePasses: await passes.countDocuments(scope), trueOverdue: truth, before: { ms: await time(before), rowsSent: b.rows, overdueShown: b.overdueSeen }, after: { ms: await time(after), rowsSent: a.rows, overdueShown: a.overdue },
  plan: (await passes.find(scope).explain('queryPlanner')).queryPlanner.winningPlan.inputStage?.indexName ?? JSON.stringify((await passes.find(scope).explain('queryPlanner')).queryPlanner.winningPlan).slice(0, 160) };
await passes.deleteMany({ _id: { $gte: base, $lt: base + 100000 } });
console.log(JSON.stringify(result, null, 1));
await client.close();
