import type { Request, Response } from 'express';
import { config } from '../config/config.ts';
import type { Language } from '../../../shared/i18n.ts';
import { c, nextId } from '../database/db.ts';
import { getSettings } from '../services/settings.ts';
import { randomToken, sha256 } from '../utils/crypto.ts';

export interface User {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  employeeId: number | null;
  employeeNo: string | null;
  mfaEnabled: boolean;
  language: Language | null;
  permissions: string[];
  roles: { key: string; name: string }[];
  /** Departments visible to this user: own, supervised, granted, and their descendants. */
  departmentIds: number[];
  /** Gates this user may operate. */
  gateIds: number[];
  /** People whose approvals this user may decide now. */
  delegatorIds: number[];
}
export interface Session { id: number; csrfToken: string; user: User }

const COOKIE = config.secureCookies ? '__Host-gpms_session' : 'gpms_session';
const cookieOptions = { httpOnly: true, secure: config.secureCookies, sameSite: 'lax' as const, path: '/' };

export function readCookie(req: Request, name = COOKIE) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, v] = part.trim().split('=');
    if (k === name) return v;
  }
}

const pick = (...fields: string[]) => [{ $project: Object.fromEntries(fields.map((k) => [k, 1])) }];
const loadBy = async (token: string, active: boolean): Promise<Session | null> => {
  const now = new Date(), idle = new Date(now.getTime() - getSettings()['auth.session_idle_minutes'] * 60_000);
  // One round trip, read fresh each time: suspensions and role changes apply at once on every server.
  const [s] = await c.sessions.aggregate([
    { $match: { tokenHash: sha256(token), revokedAt: null, expiresAt: { $gt: now }, lastSeenAt: { $gt: idle } } },
    { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'u', pipeline: [{ $match: { status: 'ACTIVE' } }] } }, { $unwind: '$u' },
    { $lookup: { from: 'employees', localField: 'u.employeeId', foreignField: '_id', as: 'e', pipeline: pick('employeeNo', 'departmentId') } },
    { $lookup: { from: 'roles', localField: 'u.roleIds', foreignField: '_id', as: 'roles', pipeline: [{ $sort: { _id: 1 } }] } },
    { $lookup: { from: 'gates', localField: 'u._id', foreignField: 'officerIds', as: 'gates', pipeline: pick('_id') } },
    { $lookup: { from: 'departments', as: 'departments', pipeline: pick('parentId', 'supervisors') } },
    { $lookup: { from: 'approval_delegations', localField: 'u._id', foreignField: 'toUserId', as: 'delegations', pipeline: [{ $match: { revokedAt: null, startsAt: { $lte: now }, endsAt: { $gte: now } } }, ...pick('fromUserId')] } },
  ]).toArray();
  if (!s) return null;
  const { u, e: [e] } = s, d: any[] = s.departments;
  const departments = new Set<number>([...(e ? [e.departmentId] : []), ...u.departmentIds,
    ...d.filter((x) => u.employeeId && Object.values(x.supervisors).includes(u.employeeId)).map((x) => x._id)]);
  for (const id of departments) for (const x of d) if (x.parentId === id) departments.add(x._id); // a Set also visits what is added while looping
  if (active && now.getTime() - s.lastSeenAt.getTime() > 60_000) await c.sessions.updateOne({ _id: s._id }, { $set: { lastSeenAt: now } });
  return { id: s._id, csrfToken: s.csrfToken, user: {
    id: u._id, username: u.username, displayName: u.displayName, email: u.email, employeeId: u.employeeId, employeeNo: e?.employeeNo ?? null, mfaEnabled: u.mfaEnabled, language: u.language ?? null,
    permissions: [...new Set<string>([...s.roles.flatMap((r: any) => r.permissions), ...(u.extraPermissions ?? [])])], roles: s.roles.map((r: any) => ({ key: r.key, name: r.name })),
    departmentIds: [...departments], gateIds: s.gates.map((g: any) => g._id), delegatorIds: s.delegations.map((x: any) => x.fromUserId),
  } };
};

/** Background refreshes do not count as activity, so an open tab cannot keep a session alive. */
export async function loadSession(req: Request, active = req.get('x-background') !== '1') {
  const token = readCookie(req);
  return token ? loadBy(token, active) : null;
}

export async function startSession(userId: number, req: Request, res: Response) {
  const token = randomToken();
  const csrf = randomToken();
  const hours = getSettings()['auth.session_max_hours'];
  const now = new Date();
  await c.sessions.insertOne({ _id: await nextId('sessions', 20), userId, tokenHash: sha256(token), csrfToken: csrf, ip: req.ip, userAgent: (req.get('user-agent') ?? '').slice(0, 300),
    createdAt: now, lastSeenAt: now, expiresAt: new Date(now.getTime() + hours * 3600_000), revokedAt: null });
  res.cookie(COOKIE, token, { ...cookieOptions, maxAge: hours * 3600_000 });
}
export const clearCookie = (res: Response) => res.clearCookie(COOKIE, cookieOptions);
