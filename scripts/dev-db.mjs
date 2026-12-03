// Starts a private MongoDB for development and tests on this computer, as a replica set with sign-in, like production.
// Data and its random password live outside the project. Nothing else on the computer is touched.
// Usage: node scripts/dev-db.mjs [stop]
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MongoClient } from 'mongodb';

const port = process.env.GPMS_DEV_DB_PORT ?? '27117';
const home = join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'gpms-dev-mongo');
const uriFile = join(home, 'uri.txt'), keyFile = join(home, 'keyfile');

function mongod() {
  if (process.env.MONGOD) return process.env.MONGOD;
  const base = 'C:/Program Files/MongoDB/Server';
  if (process.platform !== 'win32' || !existsSync(base)) return 'mongod';
  return join(base, readdirSync(base).sort((a, b) => parseFloat(b) - parseFloat(a))[0], 'bin', 'mongod.exe');
}
const connect = async (uri, ms = 1500) => {
  const c = new MongoClient(uri, { serverSelectionTimeoutMS: ms, directConnection: true });
  try { await c.connect(); await c.db('admin').command({ ping: 1 }); return c; } catch (e) { await c.close(); throw e; }
};
const bare = `mongodb://127.0.0.1:${port}/?directConnection=true`;
const up = () => connect(bare).then((c) => c.close().then(() => true), () => false);

if (process.argv[2] === 'stop') {
  const c = await connect(readFileSync(uriFile, 'utf8'));
  await c.db('admin').command({ shutdown: 1, force: true }).catch(() => {});
  await c.close();
  process.exit();
}
mkdirSync(join(home, 'data'), { recursive: true });
if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(60).toString('base64'), { mode: 0o600 });
if (!(await up())) {
  spawn(mongod(), ['--dbpath', join(home, 'data'), '--port', port, '--bind_ip', '127.0.0.1', '--replSet', 'gpms', '--keyFile', keyFile, '--logpath', join(home, 'mongod.log'), '--logappend', '--wiredTigerCacheSizeGB', '2'],
    { detached: true, stdio: 'ignore', windowsHide: true }).on('error', (e) => { console.error('MongoDB could not start: ' + e.message); process.exit(1); }).unref();
  for (let i = 0; !(await up()); i++) if (i > 20) { console.error('MongoDB did not start. See ' + join(home, 'mongod.log')); process.exit(1); }
}
if (!existsSync(uriFile)) {
  // Allowed without a password only from this computer, and only until the first user exists.
  const c = await connect(bare), admin = c.db('admin'), pwd = randomBytes(18).toString('hex');
  await admin.command({ replSetInitiate: { _id: 'gpms', members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
  while (!(await admin.command({ hello: 1 })).isWritablePrimary) await new Promise((r) => setTimeout(r, 200));
  await admin.command({ createUser: 'owner', pwd, roles: ['root'] });
  await c.close();
  writeFileSync(uriFile, `mongodb://owner:${pwd}@127.0.0.1:${port}/?authSource=admin&replicaSet=gpms`, { mode: 0o600 });
}
console.log(`Ready on 127.0.0.1:${port}. The connection string is in ${uriFile}`);
