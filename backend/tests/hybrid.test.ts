// Runs separate server processes against one database: the factory server, the public server, a second factory server,
// and one whose connection to the database can be cut. Everything runs on this computer, so it does not prove a real deployment.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { connect, createServer, type Socket } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { c, Client, close, DEV_PASSWORD, employeeId, gate, inMinutes, qr, reason } from './helpers.ts';

const PORTS = { factory: 4201, cloud: 4202, factory2: 4203, cut: 4204 }, TUNNEL = 4205;
type Server = keyof typeof PORTS;
const processes: ChildProcess[] = [], links = new Set<Socket>();
let online = true;
const db = new URL(process.env.MONGODB_URI!), tunnelled = new URL(db);
// The tunnel forwards to the real database until the "internet" goes away.
const tunnel = createServer((s) => {
  if (!online) return void s.destroy();
  const up = connect(Number(db.port), db.hostname);
  for (const [a, b] of [[s, up], [up, s]]) { links.add(a); a.on('error', () => {}).on('close', () => { links.delete(a); b.destroy(); }); }
  s.pipe(up).pipe(s);
});
tunnelled.port = String(TUNNEL);
tunnelled.searchParams.delete('replicaSet');
tunnelled.searchParams.set('directConnection', 'true');

class Remote extends Client {
  server: Server;
  lang = 'en';
  constructor(server: Server) { super(); this.server = server; }
  override raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const bin = body instanceof Uint8Array;
    return fetch(`http://127.0.0.1:${PORTS[this.server]}/api/v1${path}`, { method, headers: { cookie: this.cookie, 'x-csrf-token': this.csrf, 'accept-language': this.lang, ...(body && !bin ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : bin ? (body as any) : JSON.stringify(body) });
  }
  /** The same signed-in browser, sent to another server. */
  on(server: Server) { const x = new Remote(server); Object.assign(x, { cookie: this.cookie, csrf: this.csrf, me: this.me, lang: this.lang }); return x; }
}
const at = async (server: Server, name: string, password = DEV_PASSWORD) => { const x = new Remote(server), r = await x.login(name, password); assert.equal(r.status, 200, `${name} on ${server}`); return x; };
const until = async (what: string, fn: () => Promise<unknown>, ms = 15_000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) if (await fn()) return; assert.fail('timed out: ' + what); };
/** Counts live messages the way a browser receives them. */
async function listen(x: Remote) {
  const stop = new AbortController(), seen: string[] = [];
  const r = await fetch(`http://127.0.0.1:${PORTS[x.server]}/api/v1/events`, { headers: { cookie: x.cookie }, signal: stop.signal });
  void (async () => { for await (const b of r.body!) seen.push(...[...Buffer.from(b).toString().matchAll(/"topic":"(\w+)"/g)].map((m) => m[1])); })().catch(() => {});
  return { seen, stop: () => stop.abort() };
}

before(async () => {
  tunnel.listen(TUNNEL, '127.0.0.1');
  for (const [name, port] of Object.entries(PORTS)) {
    const env = { ...process.env, PORT: String(port), DEPLOYMENT_MODE: name === 'cloud' ? 'cloud' : 'local', ALLOW_GATE_MOVEMENTS: '', RUN_JOBS: 'true', ...(name === 'cut' && { MONGODB_URI: tunnelled.href, RUN_JOBS: 'false' }) } as NodeJS.ProcessEnv;
    delete env.ALLOW_GATE_MOVEMENTS;
    processes.push(spawn(process.execPath, [resolve(import.meta.dirname, '../src/server.ts')], { env, stdio: 'ignore' }));
  }
  for (const port of Object.values(PORTS)) await until('server ' + port, () => fetch(`http://127.0.0.1:${port}/api/v1/health/ready`).then((r) => r.ok, () => false), 30_000);
});
after(async () => {
  await Promise.all(processes.map((p) => new Promise((r) => { p.on('exit', r); p.kill(); })));
  tunnel.close();
  for (const s of links) s.destroy();
  await close();
});

test('one pass, from request to return, across the factory and public servers', async (t) => {
  const step = (s: string) => t.diagnostic(s);
  const employee = await at('factory', 'employee');
  await employee.ok('PUT', '/auth/language', { language: 'si' });
  employee.lang = 'si';
  const id = (await employee.ok('POST', '/passes', { type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Temporary exit'), purpose: 'බැංකු කටයුත්තක්', startsAt: inMinutes(5), returnDueAt: inMinutes(120) })).id;
  const letter = Buffer.from('%PDF-1.4 ලිපිය'), file = await employee.ok('POST', `/passes/${id}/attachments?filename=letter.pdf`, letter);
  await employee.ok('POST', `/passes/${id}/submit`);
  step('1-3  employee, factory server, Sinhala: request submitted with a document');

  const executive = await at('cloud', 'executive');
  const waiting = (await executive.ok('GET', '/approvals')).find((a: any) => (a.passId ?? a.id) === id);
  assert.ok(waiting, 'the executive sees the request');
  assert.equal(Buffer.compare(Buffer.from(await (await executive.raw('GET', `/attachments/${file.id}`)).arrayBuffer()), letter), 0, 'document readable on the other server');
  const approvalId = async () => (await c.gate_passes.findOne({ _id: id }))!.approvals.find((a: any) => a.status === 'PENDING').id;
  const live = await listen(employee);
  const first = await approvalId(), both = await Promise.all([executive, executive.on('factory'), executive.on('cloud'), executive.on('factory2')].map((x) => x.call('POST', `/approvals/${first}/decision`, { decision: 'APPROVE' })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409, 409, 409], 'one approval, whichever server receives it');
  step('4-6  executive, public server, English: approved once, although sent to three servers at the same time');

  const manager = await at('cloud', 'manager');
  await manager.ok('PUT', '/auth/language', { language: 'si' });
  assert.equal((await manager.on('factory').ok('GET', '/auth/me')).user.language, 'si', 'language follows the account');
  const second = await approvalId();
  await new Promise((r) => setTimeout(r, 3000)); // messages about the first approval have arrived by now
  live.seen.length = 0;
  const clicked = Date.now();
  assert.equal((await manager.ok('POST', `/approvals/${second}/decision`, { decision: 'APPROVE' })).status, 'ISSUED');
  await until('live update on the factory server', async () => live.seen.includes('passes'));
  step(`7-9  manager, public server, Sinhala: final approval; the employee's browser on the factory server was told within ${Date.now() - clicked} ms`);
  live.stop();

  assert.match((await employee.ok('GET', `/passes/${id}/qr`)).image, /^data:image\/png/);
  const pdf = await employee.raw('GET', `/passes/${id}/pdf`);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  await until('notification', async () => (await employee.ok('GET', '/notifications?pageSize=50')).some((n: any) => n.link === `/passes/${id}`));
  step('10-11 employee, factory server: QR pass and Sinhala PDF');

  const code = await qr(id), gateId = await gate('MAIN');
  const refused = await at('cloud', 'security');
  assert.equal((await refused.call('POST', '/gate/verify', { gateId, code })).status, 403, 'the public server never records movements');
  const security = await at('factory', 'security');
  await security.ok('PUT', '/auth/language', { language: 'si' });
  const move = async () => {
    const servers = [security, security.on('factory2'), security, security.on('factory2')];
    const checks = await Promise.all(servers.map((x) => x.ok('POST', '/gate/verify', { gateId, code })));
    const r = await Promise.all(servers.map((x, i) => x.call('POST', '/gate/movements', { verificationId: checks[i].verificationId })));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 409, 409, 409], 'one movement, whichever server receives it');
    return r.find((x) => x.status === 200)!.data;
  };
  assert.equal((await move()).status, 'ACTIVE');
  step('12-15 security, factory servers, Sinhala: exit recorded once; the public server refused to record it');
  assert.equal((await manager.ok('GET', `/passes/${id}`)).status, 'ACTIVE');
  step('16   manager, public server: sees the movement');
  assert.equal((await move()).status, 'COMPLETED');
  const views = await Promise.all((['factory', 'cloud', 'factory2'] as const).map((s) => manager.on(s).ok('GET', `/passes/${id}`)));
  for (const v of views) assert.deepEqual(v, views[0]);
  assert.equal(views[0].status, 'COMPLETED');
  step('17-18 return recorded; all servers show the same completed pass');

  const admin = await at('cloud', 'admin'), history = await Promise.all((['factory', 'cloud'] as const).map((s) => admin.on(s).ok('GET', `/audit?entityType=gate_pass&entityId=${id}&pageSize=100`)));
  assert.ok(history[0].length >= 5);
  assert.deepEqual(history[0], history[1]);
  step('19   both servers show the same audit history');
  const report = (language: string) => manager.raw('GET', `/reports/movements?format=csv&language=${language}`).then((r) => { assert.equal(r.status, 200); return r.text(); });
  const [en, si] = [await report('en'), await report('si')];
  assert.equal(en.trim().split('\n').length, si.trim().split('\n').length);
  assert.ok(!/[඀-෿]/.test(en.split('\n')[0]) && /[඀-෿]/.test(si.split('\n')[0]));
  step('20   the same report exported in English and Sinhala');
  for (const s of ['factory', 'cloud'] as const) assert.equal((await (await at(s, 'employee2')).call('GET', `/passes/${id}`)).status, 404, 'another employee');
});

test('a password change and a sign-out apply on every server', async () => {
  const a = await at('factory', 'employee2'), other = await at('cloud', 'employee2');
  await a.ok('POST', '/auth/change-password', { current: DEV_PASSWORD, password: 'Another-Password#31' });
  assert.equal((await other.call('GET', '/auth/me')).status, 401, 'other sessions end');
  assert.equal((await new Remote('cloud').login('employee2')).status, 401);
  const b = await at('cloud', 'employee2', 'Another-Password#31');
  await b.ok('POST', '/auth/logout');
  assert.equal((await b.on('factory').call('GET', '/auth/me')).status, 401);
});

test('three servers running the same jobs notify once', async () => {
  const hr = await at('cloud', 'hr'), id = (await hr.ok('POST', '/passes', { type: 'EMPLOYEE', employeeId: await employeeId('E1001'), reasonId: await reason('EMPLOYEE', 'Temporary exit'), purpose: 'Test', startsAt: inMinutes(5), returnDueAt: inMinutes(60) })).id;
  await hr.ok('POST', `/passes/${id}/submit`);
  await until('events processed', async () => !(await c.app_events.countDocuments({ processedAt: null })));
  const doubles = await c.notifications.aggregate([{ $group: { _id: { e: '$eventId', u: '$userId' }, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]).toArray();
  assert.deepEqual(doubles, []);
  assert.equal(await c.notifications.countDocuments({ link: `/passes/${id}`, type: 'APPROVAL_REQUIRED' }), 1);
});

test('without the database nothing is approved or issued, and work continues afterwards', async () => {
  const u = await at('cut', 'employee'), body = { type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Temporary exit'), purpose: 'Offline test', startsAt: inMinutes(5), returnDueAt: inMinutes(60) };
  online = false;
  for (const s of links) s.destroy();
  const r = await u.call('POST', '/passes', body);
  assert.deepEqual([r.status, r.error.code], [503, 'UNAVAILABLE']);
  u.lang = 'si';
  assert.match((await u.call('GET', '/passes')).error.message, /[඀-෿]/, 'explained in Sinhala');
  assert.equal((await u.raw('GET', '/health/ready')).status, 503);
  assert.equal(await c.gate_passes.countDocuments({ purpose: 'Offline test' }), 0);
  online = true;
  await until('recovery', async () => (await u.call('GET', '/passes')).status === 200, 30_000);
  await u.ok('POST', '/passes', body);
  assert.equal(await c.gate_passes.countDocuments({ purpose: 'Offline test' }), 1);
});
