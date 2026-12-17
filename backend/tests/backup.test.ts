// Runs the real backup and restore commands.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { ownerClient, ownerUri } from './database.ts';
import { Client, c, close, issued, owner, png, submitted } from './helpers.ts';

const COPY = 'GatePassesManagementSystem_restoretest', dir = mkdtempSync(join(tmpdir(), 'gpms-backup-'));
after(async () => { await ownerClient.db(COPY).dropDatabase(); rmSync(dir, { recursive: true }); await close(); });
const run = (args: string[], more = {}) => spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/database/backup.ts'), ...args],
  { encoding: 'utf8', env: { ...process.env, MONGODB_URI: ownerUri, BACKUP_DIR: dir, BACKUP_KEY, ...more } });
const BACKUP_KEY = randomBytes(32).toString('base64');

test('a backup restores completely, and restore never overwrites', async () => {
  await issued();
  await submitted();
  const hr = new Client();
  await hr.login('hr');
  // Larger than one GridFS chunk.
  const photo = png(600, 400, randomBytes(720_400));
  const { _id } = (await c.employees.findOne())!;
  assert.equal((await hr.call('PUT', `/employees/${_id}/photo?filename=p.png`, photo)).status, 204);

  const made = run(['backup']);
  assert.equal(made.status, 0, made.stderr);
  const file = join(dir, readdirSync(dir).find((f) => f.endsWith('.gpms'))!);
  assert.ok(!readFileSync(file).includes(Buffer.from('audit_logs')), 'encrypted');

  const contents = async (db: typeof owner) => {
    const out: Record<string, unknown> = {};
    for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
      if (name.startsWith('system.')) continue;
      const h = createHash('sha256');
      let n = 0;
      if (!['sessions', 'password_tokens', 'rate_limits', 'leases', 'live_events', 'system_status'].includes(name)) for await (const d of db.collection(name).find({}, { raw: true }).sort({ _id: 1 })) { h.update(d as any); n++; }
      out[name] = [n, h.digest('hex'), (await db.collection(name).indexes()).map((i) => i.name).sort(), (await db.listCollections({ name }).next() as any).options];
    }
    return out;
  };
  assert.notEqual(run(['restore', file]).status, 0, 'a target must be named');
  const bad = join(dir, 'damaged.bin'), bytes = readFileSync(file);
  bytes[bytes.length >> 1] ^= 1;
  writeFileSync(bad, bytes);
  assert.match(run(['restore', bad, '--target', COPY]).stderr, /damaged/);
  writeFileSync(bad, readFileSync(file).subarray(0, -5000));
  assert.match(run(['restore', bad, '--target', COPY]).stderr, /damaged/);
  copyFileSync(file, bad);
  assert.match(run(['restore', bad, '--target', COPY], { BACKUP_KEY: randomBytes(32).toString('base64') }).stderr, /BACKUP_KEY/);
  assert.equal((await ownerClient.db(COPY).listCollections().toArray()).length, 0, 'nothing written so far');
  assert.match(run(['restore', file, '--target', 'GatePassesManagementSystem']).stderr, /Only production backups/);

  const r = run(['restore', file, '--target', COPY]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(await contents(ownerClient.db(COPY)), await contents(owner), 'every record, index and rule');
  assert.match(run(['restore', file, '--target', COPY]).stderr, /Refusing/);
});
