// The database connection goes silent without closing: a computer that sleeps, a cut cable, a cloud failover.
// The server must answer with errors, stay alive, and work again by itself.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { connect, createServer, type Socket } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { c, Client, close } from './helpers.ts';

const TUNNEL = 4215, PORTS = { jobs: 4216, web: 4217 };
const servers: Record<string, { p: ChildProcess; log: string }> = {}, links = new Set<Socket>();
const held: (() => void)[] = [];
let silent = false;
const db = new URL(process.env.MONGODB_URI!), tunnelled = new URL(db);
const tunnel = createServer((s) => {
  const up = connect(Number(db.port), db.hostname);
  for (const [a, b] of [[s, up], [up, s]]) { links.add(a); a.on('data', (d) => { if (silent) held.push(() => b.write(d)); else b.write(d); }).on('error', () => {}).on('close', () => { links.delete(a); b.destroy(); }); }
});
tunnelled.port = String(TUNNEL);
tunnelled.searchParams.delete('replicaSet');
tunnelled.searchParams.set('directConnection', 'true');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const get = (port: number, path: string, cookie = '') => fetch(`http://127.0.0.1:${port}/api/v1${path}`, { headers: { cookie }, signal: AbortSignal.timeout(60_000) });
const ready = async (port: number) => { for (const end = Date.now() + 40_000; Date.now() < end; await wait(200)) if (await get(port, '/health/ready').then((r) => r.ok, () => false)) return true; return false; };

before(async () => {
  tunnel.listen(TUNNEL, '127.0.0.1');
  for (const [name, port] of Object.entries(PORTS)) {
    const p = spawn(process.execPath, [resolve(import.meta.dirname, '../src/server.ts')], { env: { ...process.env, PORT: String(port), MONGODB_URI: tunnelled.href, RUN_JOBS: String(name === 'jobs') }, stdio: ['ignore', 'ignore', 'pipe'] });
    servers[name] = { p, log: '' };
    p.stderr!.on('data', (d) => { servers[name].log += d; });
  }
  assert.deepEqual(await Promise.all(Object.values(PORTS).map(ready)), [true, true]);
});
after(async () => {
  for (const s of links) s.destroy();
  await Promise.all(Object.values(servers).map(({ p }) => p.exitCode !== null || new Promise((r) => { p.on('exit', r); p.kill(); })));
  tunnel.close();
  await close();
});

test('a silent database connection stops no server, and everything works again afterwards', { timeout: 180_000 }, async () => {
  const x = new Client();
  await x.login('manager');
  const stop = new AbortController();
  for (const port of Object.values(PORTS)) void fetch(`http://127.0.0.1:${port}/api/v1/events`, { headers: { cookie: x.cookie }, signal: stop.signal }).then((r) => r.text()).catch(() => {});
  await wait(500);
  silent = true;
  const asked: Promise<number>[] = [];
  for (let i = 0; i < 7; i++) {
    for (const port of Object.values(PORTS)) for (const path of ['/dashboard', '/passes', '/auth/me', '/approvals']) asked.push(get(port, path, x.cookie).then((r) => r.status, () => 0));
    await wait(4000);
  }
  silent = false;
  for (const f of held.splice(0)) f();
  const answers = await Promise.all(asked);
  stop.abort();
  for (const [name, s] of Object.entries(servers)) assert.equal(s.p.exitCode, null, `${name} stopped: ${s.log.slice(-1500)}`);
  assert.ok(answers.every((a) => a === 200 || a >= 500), `answers ${[...new Set(answers)]}`);
  assert.ok(answers.some((a) => a >= 500), 'the silence was long enough to be noticed');
  for (const port of Object.values(PORTS)) {
    assert.ok(await ready(port));
    assert.equal((await get(port, '/dashboard', x.cookie)).status, 200);
  }
  assert.ok(await c.users.findOne({}));
});
