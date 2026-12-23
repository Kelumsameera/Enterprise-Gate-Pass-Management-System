// Only for a MongoDB on our own server; Atlas has its own accounts. Safe to run again.
// Makes the application's account, with rights that cannot change history, and the read-only backup account.
// Runs as the database owner. The names and passwords are taken from MONGODB_APP_URI and MONGODB_BACKUP_URI.
import { client, database } from './db.ts';
import { appPrivileges } from './migrate.ts';

const admin = client.db('admin'), ROLE = 'gpmsApplication';
async function account(uri: string, roles: any[]) {
  const u = new URL(uri), name = decodeURIComponent(u.username), user = { pwd: decodeURIComponent(u.password), roles };
  if (!name || !user.pwd) throw new Error('The address has no user name or password.');
  const exists = (await admin.command({ usersInfo: name })).users.length;
  await admin.command(exists ? { updateUser: name, ...user } : { createUser: name, ...user });
}
try {
  const role = { privileges: appPrivileges(database.databaseName), roles: [] };
  const exists = (await admin.command({ rolesInfo: ROLE })).roles.length;
  await admin.command(exists ? { updateRole: ROLE, ...role } : { createRole: ROLE, ...role });
  await account(process.env.MONGODB_APP_URI ?? '', [ROLE]);
  if (process.env.MONGODB_BACKUP_URI) await account(process.env.MONGODB_BACKUP_URI, [{ role: 'read', db: database.databaseName }]);
  console.log(`${database.databaseName}: accounts are ready.`);
} catch (e: any) { console.error(e.message); process.exitCode = 1; }
await client.close();
