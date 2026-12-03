// Read-only. Usage: npm run db:check, npm run users:check, npm run db:role
import { c, client, COLLECTIONS, database } from './db.ts';
import { appPrivileges } from './migrate.ts';
import { join } from '../utils/query.ts';

async function users() {
  const rows = await c.users.aggregate([{ $sort: { username: 1 } }, ...join('employees', 'employeeId', 'no', 'employeeNo'), ...join('employees', 'employeeId', 'departmentId', 'departmentId'), ...join('departments', 'departmentId', 'department'),
    { $lookup: { from: 'roles', localField: 'roleIds', foreignField: '_id', as: 'roles' } }, { $lookup: { from: 'gates', localField: '_id', foreignField: 'officerIds', as: 'gates' } },
    { $project: { username: 1, displayName: 1, roles: '$roles.key', no: 1, department: 1, status: 1, language: 1, gates: '$gates.code' } }]).toArray();
  console.table(rows.map((u) => ({ username: u.username, name: u.displayName, role: u.roles.join(', '), 'employee no': u.no ?? '', department: u.department ?? '', status: u.status, language: u.language ?? 'default', gates: u.gates.join(', ') })));
  console.log(`${database.databaseName}: ${rows.length} accounts`);
}
async function health() {
  const start = performance.now(), hello = await database.admin().command({ hello: 1 }), ms = Math.round(performance.now() - start);
  const have = new Set((await database.listCollections({}, { nameOnly: true }).toArray()).map((x) => x.name)), missing = COLLECTIONS.filter((x) => !have.has(x));
  const applied = have.has('database_migrations') ? (await c.database_migrations.find().sort({ _id: 1 }).toArray()).map((m) => m._id) : [];
  console.log(`Database:      ${database.databaseName}\nReached in:    ${ms} ms\nTransactions:  ${hello.setName ? 'supported' : 'NOT supported: a replica set is required'}`);
  console.log(`Collections:   ${missing.length ? `${missing.length} of ${COLLECTIONS.length} missing. Run "npm run db:init"` : 'complete'}\nMigrations:    ${applied.join(', ') || 'none'}`);
  if (!hello.setName || missing.length) process.exitCode = 1;
}
/** The restricted application role as an Atlas CLI command. Atlas does not accept roles made through the database itself. */
async function role() {
  const rights = appPrivileges(database.databaseName).flatMap(({ resource: r, actions }) => actions.map((a) => `${a.replace(/[A-Z]/g, '_$&').toUpperCase()}@${r.db}${r.collection && '.' + r.collection}`));
  console.log(`atlas customDbRoles create gpmsApplication --privilege "${rights.join(',')}"`);
}
try { await ({ users, role }[process.argv[2]] ?? health)(); } catch (e: any) { console.error(`${database.databaseName}: ${e.message}`); process.exitCode = 1; }
await client.close();
