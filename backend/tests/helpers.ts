// Integration tests run the real API against a real MongoDB replica set whose test database is rebuilt for every test file.
import type { AddressInfo } from 'node:net';
import { deflateSync } from 'node:zlib';
import { ownerClient, ownerDb, prepare } from './database.ts';

await prepare({ APP_URL: 'http://gpms.test', TRUST_PROXY: '0', SMTP_URL: process.env.TEST_SMTP_URL ?? '', MAIL_FROM: 'Gate Pass System <gpms@example.test>' });
export const { c, db, tx, client } = await import('../src/database/db.ts');
export const settings = await import('../src/services/settings.ts');
export const jobs = await import('../src/jobs/jobs.ts');
const { seedDev, DEV_PASSWORD } = await import('../seeds/dev.ts');
const { app } = await import('../src/app.ts');
const { resetLimits } = await import('../src/middleware/rate-limit.ts');
const events = await import('../src/services/events.ts');
export { resetLimits, DEV_PASSWORD };

await seedDev();
await c.system_settings.updateOne({ _id: 'gate.min_seconds_between_movements' as any }, { $set: { value: 0 } });
await settings.loadSettings();
await events.startListener();
const server = app.listen(0);
export const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
export async function close() {
  await events.stopLive();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await client.close();
  await ownerClient.close();
}

/** The database as its owner, for tests about what the application's own account must not do. */
export const owner = ownerDb;

export class Client {
  cookie = '';
  csrf = '';
  me: any;
  async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const bin = body instanceof Uint8Array;
    return fetch(base() + path, { method, headers: { cookie: this.cookie, 'x-csrf-token': this.csrf, ...(body && !bin ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : bin ? (body as any) : JSON.stringify(body) });
  }
  async call(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
    const r = await this.raw(method, path, body, headers), text = await r.text();
    const json = text ? JSON.parse(text) : {};
    return { status: r.status, data: json.data, meta: json.meta, error: json.error };
  }
  /** Call that must succeed. */
  async ok(method: string, path: string, body?: unknown) {
    const r = await this.call(method, path, body);
    if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.error)}`);
    return r.data;
  }
  async login(username: string, password = DEV_PASSWORD, code?: string) {
    const r = await this.raw('POST', '/auth/login', { username, password, code });
    this.cookie = (r.headers.getSetCookie()[0] ?? '').split(';')[0];
    if (r.ok) { this.me = await this.ok('GET', '/auth/me'); this.csrf = this.me.csrfToken; }
    return r;
  }
}
const cache = new Map<string, Client>();
export async function as(username: string) {
  let u = cache.get(username);
  if (!u) {
    u = new Client();
    const r = await u.login(username);
    if (!r.ok) throw new Error('login failed for ' + username);
    cache.set(username, u);
  }
  return u;
}
export const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
export const reason = async (passType: string, name: string) => (await c.pass_reasons.findOne({ passType, name }))!._id;
export const gate = async (code: string) => (await c.gates.findOne({ code }))!._id;
export const employeeId = async (employeeNo: string) => (await c.employees.findOne({ employeeNo }))!._id;
export const pass = async (_id: number) => (await c.gate_passes.findOne({ _id }))!;
export const setPass = (_id: number, values: object) => c.gate_passes.updateOne({ _id }, { $set: values });
export const setUser = (username: string, values: object) => c.users.updateOne({ username }, { $set: values });
export const username = async (_id: number) => (await c.users.findOne({ _id }))!.username as string;
export const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);

export async function draft(user: string, over: object = {}) {
  const u = await as(user);
  return (await u.ok('POST', '/passes', { type: 'EMPLOYEE', reasonId: await reason('EMPLOYEE', 'Temporary exit'), purpose: 'Bank visit', startsAt: inMinutes(5), returnDueAt: inMinutes(120), ...over })).id as number;
}
export async function submitted(user = 'employee', over: object = {}) {
  const id = await draft(user, over);
  await (await as(user)).ok('POST', `/passes/${id}/submit`);
  return id;
}
export async function approval(passId: number) {
  const a = (await pass(passId)).approvals.find((x: any) => x.status === 'PENDING');
  return { id: a.id as number, username: await username(a.assignees[0]) };
}
/** Approves every level as its assigned approver and returns the issued pass with its QR content. */
export async function issued(user = 'employee', over: object = {}) {
  const id = await submitted(user, over);
  for (;;) {
    const a = await approval(id);
    const r = await (await as(a.username)).ok('POST', `/approvals/${a.id}/decision`, { decision: 'APPROVE' });
    if (r.status === 'ISSUED') break;
  }
  return { id, code: await qr(id) };
}
export async function qr(passId: number) {
  const { decrypt } = await import('../src/utils/crypto.ts');
  return 'GPMS1:' + decrypt((await pass(passId)).qr.at(-1).enc);
}
export const status = async (id: number) => (await pass(id)).status;
export async function verify(code: string, g = 'MAIN', officer = 'security') {
  return (await as(officer)).ok('POST', '/gate/verify', { gateId: await gate(g), code });
}
export async function move(code: string, extra: object = {}, g = 'MAIN', officer = 'security') {
  const v = await verify(code, g, officer);
  if (!v.ok) throw new Error('verify refused: ' + v.code);
  return (await as(officer)).ok('POST', '/gate/movements', { verificationId: v.verificationId, ...extra });
}

const chunk = (type: string, data: Buffer) => { const n = Buffer.alloc(4); n.writeUInt32BE(data.length); return Buffer.concat([n, Buffer.from(type), data, Buffer.alloc(4)]); };
/** A small valid image with things in it that must not be stored. */
export const png = (w: number, h: number, pixels = Buffer.alloc((w * 3 + 1) * h)) => {
  const size = Buffer.alloc(13);
  size.writeUInt32BE(w, 0); size.writeUInt32BE(h, 4); size.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', size), chunk('eXIf', Buffer.from('GPS position')), chunk('tEXt', Buffer.from('secret comment')), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)), Buffer.from('<script>hidden</script>')]);
};
