// Only for a MongoDB on our own server; Atlas has its own accounts. Safe to run again.
// Makes the application's account, with rights that cannot change history, and the backup account, which can only read
// and note when the last backup was made.
// Runs as the database owner. The names and passwords are taken from MONGODB_APP_URI and MONGODB_BACKUP_URI.
import { client, database } from './db.ts';
import { appPrivileges } from './migrate.ts';

const admin = client.db('admin'), db = database.databaseName;
async function role(name: string, privileges: any[], roles: any[] = []) {
  const exists = (await admin.command({ rolesInfo: name })).roles.length, rights = { privileges, roles };
  await admin.command(exists ? { updateRole: name, ...rights } : { createRole: name, ...rights });
}
async function account(uri: string, roles: string[]) {
  const u = new URL(uri), name = decodeURIComponent(u.username), user = { pwd: decodeURIComponent(u.password), roles };
  if (!name || !user.pwd) throw new Error('The address has no user name or password.');
  const exists = (await admin.command({ usersInfo: name })).users.length;
  await admin.command(exists ? { updateUser: name, ...user } : { createUser: name, ...user });
}
try {
  await role('gpmsApplication', appPrivileges(db));
  await account(process.env.MONGODB_APP_URI ?? '', ['gpmsApplication']);
  if (process.env.MONGODB_BACKUP_URI) {
    await role('gpmsBackup', [{ resource: { db, collection: 'system_status' }, actions: ['find', 'insert', 'update'] }], [{ role: 'read', db }]);
    await account(process.env.MONGODB_BACKUP_URI, ['gpmsBackup']);
  }
  console.log(`${db}: accounts are ready.`);
} catch (e: any) { console.error(e.message); process.exitCode = 1; }
await client.close();
