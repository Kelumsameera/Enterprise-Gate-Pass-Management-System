// Prepares an empty test database. Tests erase data, so they only ever run on a MongoDB server on this computer.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { MongoClient } from 'mongodb';

export const TEST_DB = 'GatePassesManagementSystem_test';
const file = join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'gpms-dev-mongo', 'uri.txt');
export const ownerUri = process.env.TEST_MONGODB_URI ?? (existsSync(file) ? readFileSync(file, 'utf8') : '');
if (!/^mongodb:\/\/([^@/]*@)?(127\.0\.0\.1|localhost)(:\d+)?\//.test(ownerUri)) throw new Error('Tests need a MongoDB server on this computer. Run "npm run db:dev" first. They erase data, so other servers are refused.');
export const ownerClient = new MongoClient(ownerUri);
export const ownerDb = ownerClient.db(TEST_DB);

/** Empties the database and returns settings for a server that signs in with the restricted production role. */
export async function prepare(env: Record<string, string>) {
  const password = randomBytes(12).toString('hex'), url = new URL(ownerUri);
  url.username = 'gpms_test_app';
  url.password = password;
  // Set before the first await: other modules of a test file may load while this function waits.
  Object.assign(process.env, { NODE_ENV: 'test', MONGODB_URI: url.href, MONGODB_DB_NAME: TEST_DB, APP_KEY: randomBytes(32).toString('base64'), SMTP_URL: '', ALLOW_GATE_MOVEMENTS: 'true', ...env });
  await ownerDb.dropDatabase();
  const r = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/database/migrate.ts')], { encoding: 'utf8', env: { ...process.env, MONGODB_URI: ownerUri } });
  if (r.status !== 0) throw new Error(r.stderr);
  const { appPrivileges } = await import('../src/database/migrate.ts'), admin = ownerClient.db('admin');
  const role = { privileges: appPrivileges(TEST_DB), roles: [] }, user = { pwd: password, roles: ['gpms_test_app'] };
  await admin.command({ createRole: 'gpms_test_app', ...role }).catch(() => admin.command({ updateRole: 'gpms_test_app', ...role }));
  await admin.command({ createUser: 'gpms_test_app', ...user }).catch(() => admin.command({ updateUser: 'gpms_test_app', ...user }));
}
