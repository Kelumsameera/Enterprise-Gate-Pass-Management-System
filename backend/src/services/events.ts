// Two event paths, both transactional:
//  - emit():  durable outbox row -> notifications (in-app + email) via the worker
//  - live():  a record every server watches -> Server-Sent Events telling permitted browsers to refresh
import type { Response } from 'express';
import type { ChangeStream } from 'mongodb';
import { c, nextId, type Tx } from '../database/db.ts';
import type { User } from '../middleware/session.ts';
import type { EventType } from '../../../shared/domain.ts';
import { loadSettings } from './settings.ts';

export async function emit(t: Tx, type: EventType, userIds: number[], payload: Record<string, unknown>) {
  const ids = [...new Set(userIds)];
  if (ids.length) await t.add('app_events', { _id: await nextId('app_events', 20), type, payload, userIds: ids, createdAt: new Date(), processedAt: null });
}

interface LiveEvent {
  topic: 'passes' | 'movements' | 'notifications' | 'incidents' | 'settings';
  users?: number[];
  departmentId?: number;
  gateId?: number | null;
}
export async function live(t: Tx, e: LiveEvent) {
  await t.add('live_events', { ...e, at: new Date() });
}

/** Only the topic name reaches the browser; data is refetched through the authorized API. */
export function mayReceive(u: User, e: LiveEvent) {
  const has = (p: string) => u.permissions.includes(p);
  if (e.users?.includes(u.id)) return true;
  if (e.topic === 'notifications') return false;
  if (e.topic === 'incidents') return has('incident.manage');
  if (has('pass.view.all') || (e.topic === 'movements' && has('gate.monitor'))) return true;
  if (has('pass.view.department') && e.departmentId && u.departmentIds.includes(e.departmentId)) return true;
  return has('gate.record') && (e.gateId ? u.gateIds.includes(e.gateId) : u.gateIds.length > 0);
}

interface Client { res: Response; user: User; refresh: () => Promise<User | null> }
const clients = new Set<Client>();
export const liveClients = () => clients.size;

export function subscribe(client: Client) {
  const { res } = client;
  // The oldest stream of a user makes way, so forgotten tabs cannot pile up.
  const mine = [...clients].filter((x) => x.user.id === client.user.id);
  if (mine.length >= 20) mine[0].res.end();
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\nevent: ready\ndata: {}\n\n');
  clients.add(client);
  // Re-check the session so revoked or suspended users lose their stream.
  const beat = setInterval(async () => {
    const user = await client.refresh().catch(() => client.user);
    if (!user) return res.end();
    client.user = user;
    res.write(': keep-alive\n\n');
  }, 25_000);
  res.on('close', () => { clearInterval(beat); clients.delete(client); });
}

const TOPICS: LiveEvent['topic'][] = ['passes', 'movements', 'notifications', 'incidents'];
let stream: ChangeStream | undefined, stopping = false;
/** Watches live events from every server. After an interruption, browsers are told to refresh everything. */
export async function startListener(again = false) {
  const s = (stream = c.live_events.watch([{ $match: { operationType: 'insert' } }]));
  s.on('change', (m: any) => {
    const e: LiveEvent = m.fullDocument;
    if (e.topic === 'settings') return void loadSettings().catch(() => {});
    for (const cl of clients) if (mayReceive(cl.user, e)) cl.res.write(`data: ${JSON.stringify({ topic: e.topic })}\n\n`);
  });
  s.on('error', () => {
    void s.close().catch(() => {});
    if (!stopping && stream === s) setTimeout(() => void startListener(true).catch(() => {}), 2000);
  });
  if (again) {
    await loadSettings().catch(() => {});
    for (const cl of clients) for (const topic of TOPICS) cl.res.write(`data: ${JSON.stringify({ topic })}\n\n`);
  }
}
export async function stopLive() {
  stopping = true;
  for (const cl of clients) cl.res.end();
  await stream?.close().catch(() => {});
}
