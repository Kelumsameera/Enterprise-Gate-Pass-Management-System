// Notifications, incidents, dashboard, audit log, settings, health and the live event stream.
import type { Dashboard, Health, NextStep, Preferences } from '../../../shared/api.ts';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { MANDATORY_EVENTS, NOTIFICATION_CATEGORIES, PASS_TYPES, PENDING_STATUSES, type NotificationCategory } from '../../../shared/domain.ts';
import { config } from '../config/config.ts';
import { c, connections, database, db, nextId, row, tx } from '../database/db.ts';
import { can, openApi, pageQuery, route } from '../middleware/route.ts';
import { sharedLimit } from '../middleware/rate-limit.ts';
import { loadSession, type User } from '../middleware/session.ts';
import { usersWith } from '../services/access.ts';
import { audit, checkAudit, unsealed } from '../services/audit.ts';
import { emit, live, liveClients, subscribe } from '../services/events.ts';
import { stored } from '../services/files.ts';
import { mailConfigured, sendMail } from '../services/mail.ts';
import { pushConfigured } from '../services/push.ts';
import { scannerConfigured } from '../services/scan.ts';
import { googleConfigured } from '../services/google.ts';
import { getLogo, getSettings, settingsSchema, settingsVersion } from '../services/settings.ts';
import { AppError, conflict, forbidden, invalid, notFound } from '../utils/errors.ts';
import { localName, tr } from '../utils/language.ts';
import { and, between, contains, day, join, list, mustExist, today } from '../utils/query.ts';
import { assignedTo, respondBy } from '../workflows/approvals.ts';

// --- Live updates ----------------------------------------------------------------
route('GET /events', {
  summary: 'Server-Sent Events: topics that changed for this user',
  handler: ({ req, res, user }) => subscribe({ res, user, refresh: async () => (await loadSession(req, false))?.user ?? null }),
});

// --- Notifications -----------------------------------------------------------------
route('GET /notifications', {
  summary: 'My notifications with unread count. Filter by category, unread, or words in the title or text',
  query: z.object({ ...pageQuery, category: z.enum(Object.keys(NOTIFICATION_CATEGORIES) as [NotificationCategory]).optional(), unread: z.enum(['1', 'true']).optional() }),
  handler: async ({ user, query: q }) => {
    const words = q.q && contains(q.q);
    const match = and([{ userId: user.id, clearedAt: null }, q.category && { type: { $in: NOTIFICATION_CATEGORIES[q.category] } }, q.unread && { readAt: null },
      words && { $or: [{ title: words }, { body: words }, { titleSi: words }, { bodySi: words }] }]);
    const at = new Date(), [page, unread] = await Promise.all([
      list('notifications', match, { createdAt: -1, _id: -1 }, q, [{ $project: { type: 1, title: localName('title'), body: localName('body'), link: 1, readAt: 1, createdAt: 1 } }]),
      c.notifications.countDocuments({ userId: user.id, readAt: null })]);
    page.meta = { ...page.meta, unread, at };
    return page;
  },
});
/** Other pages and devices of the same person update their unread number too. */
const changeMine = async (userId: number, match: object, set: object) => {
  const r = await c.notifications.updateMany({ userId, ...match }, [{ $set: set }]);
  if (r.modifiedCount) await live(db, { topic: 'notifications', users: [userId] });
};
route('POST /notifications/read', {
  summary: 'Mark some or all notifications as read', body: z.object({ ids: z.array(z.number().int()).max(100).optional() }),
  handler: ({ user, body }) => changeMine(user.id, { readAt: null, ...(body.ids && { _id: { $in: body.ids } }) }, { readAt: new Date() }),
});
route('POST /notifications/clear', {
  summary: 'Empty my notification list up to a moment. The records stay for reports and retention', body: z.object({ until: z.iso.datetime() }),
  handler: ({ user, body }) => changeMine(user.id, { clearedAt: null, createdAt: { $lte: new Date(body.until) } }, { clearedAt: new Date(), readAt: { $ifNull: ['$readAt', new Date()] } }),
});
route('GET /notifications/preferences', {
  summary: 'My email preferences',
  handler: async ({ user }): Promise<Preferences> => {
    const [templates, me] = await Promise.all([c.notification_templates.find().sort({ _id: 1 }).toArray(), c.users.findOne({ _id: user.id })]);
    return { emailAvailable: mailConfigured() && !!user.email, items: templates.map((t) => ({ eventType: t._id, mandatory: MANDATORY_EVENTS.includes(t._id), email: MANDATORY_EVENTS.includes(t._id) ? t.emailEnabled : me!.emailPreferences[t._id] ?? t.emailEnabled })) };
  },
});
route('PUT /notifications/preferences', {
  summary: 'Change one email preference', body: z.object({ eventType: z.string().regex(/^[A-Z_]{1,50}$/), email: z.boolean() }),
  handler: async ({ user, body: b }) => { if (MANDATORY_EVENTS.includes(b.eventType)) throw invalid('This notification is always sent.'); await c.users.updateOne({ _id: user.id }, { $set: { [`emailPreferences.${b.eventType}`]: b.email } }); },
});
route('GET /notifications/templates', {
  summary: 'Notification templates', perm: 'settings.manage',
  handler: async () => (await c.notification_templates.find().sort({ _id: 1 }).toArray()).map(({ _id, ...t }) => ({ eventType: _id, ...t })),
});
route('PUT /notifications/templates/:type', {
  summary: 'Edit a notification template', perm: 'settings.manage',
  body: z.object({ title: z.string().trim().min(1).max(150), body: z.string().trim().min(1).max(1000), titleSi: z.string().trim().min(1).max(150), bodySi: z.string().trim().min(1).max(1000), emailEnabled: z.boolean() }),
  handler: ({ body: b, req, ...ctx }) => tx(async (t) => {
    if (!(await c.notification_templates.updateOne({ _id: String(req.params.type) as any }, { $set: b }, t.o)).matchedCount) throw notFound('Template');
    await audit(t, ctx, 'template.update', 'notification_template', req.params.type, b);
  }),
});

// --- Security incidents --------------------------------------------------------------
route('GET /incidents', {
  summary: 'Security incidents: all with incident.manage, otherwise my own', perm: ['incident.report', 'incident.manage'],
  query: z.object({ ...pageQuery, status: z.enum(['OPEN', 'RESOLVED']).optional() }),
  handler: ({ user, query: q }) => list('security_incidents', and([!can(user, 'incident.manage') && { reportedBy: user.id }, q.status && { status: q.status }, q.q && { title: contains(q.q) }]), { _id: -1 }, q,
    [...join('gates', 'gateId', 'gateName'), ...join('gate_passes', 'passId', 'passNo', 'passNo'), ...join('users', 'reportedBy', 'reporterName', 'displayName'), ...join('users', 'resolvedBy', 'resolverName', 'displayName')]),
});
route('POST /incidents', {
  summary: 'Report a security incident', perm: 'incident.report',
  body: z.object({ title: z.string().trim().min(3).max(150), description: z.string().trim().min(3).max(2000), severity: z.enum(['LOW', 'MEDIUM', 'HIGH']), gateId: z.number().int().nullish(), passNo: z.string().trim().max(30).nullish() }),
  handler: ({ body: b, ...ctx }) => tx(async (t) => {
    const pass = b.passNo ? await c.gate_passes.findOne({ passNo: b.passNo.toUpperCase(), status: { $ne: 'DRAFT' } }, { ...t.o, projection: { _id: 1 } }) : null;
    if (b.passNo && !pass) throw notFound('Gate pass');
    await mustExist(t, { gates: [b.gateId] });
    const id = await nextId('security_incidents');
    await t.add('security_incidents', { _id: id, title: b.title, description: b.description, severity: b.severity, gateId: b.gateId ?? null, passId: pass?._id ?? null, status: 'OPEN', reportedBy: ctx.user.id, createdAt: new Date(), resolution: null, resolvedBy: null, resolvedAt: null });
    await emit(t, 'SECURITY_INCIDENT', (await usersWith(t, 'incident.manage')).map((u) => u._id), { title: b.title, severity: b.severity, link: '/incidents' });
    await live(t, { topic: 'incidents', users: [ctx.user.id] });
    await audit(t, ctx, 'incident.create', 'incident', id, b);
    return { id };
  }),
});
route('POST /incidents/:id/resolve', {
  summary: 'Resolve an incident', perm: 'incident.manage', body: z.object({ resolution: z.string().trim().min(3).max(1000) }),
  handler: ({ id, body, ...ctx }) => tx(async (t) => {
    const i = await c.security_incidents.findOneAndUpdate({ _id: id(), status: 'OPEN' }, { $set: { status: 'RESOLVED', resolution: body.resolution, resolvedBy: ctx.user.id, resolvedAt: new Date() } }, t.o);
    if (!i) throw notFound('Open incident');
    await live(t, { topic: 'incidents', users: [i.reportedBy] });
    await audit(t, ctx, 'incident.resolve', 'incident', id(), body);
  }),
});

// --- Dashboard -------------------------------------------------------------------------
/** Counts the records of a group that meet a condition. */
const when = (...all: object[]) => ({ $sum: { $cond: [{ $and: all }, 1, 0] } });
const is = (field: string, ...values: unknown[]) => ({ $in: ['$' + field, values] });

/** What this person has to do themselves, the most urgent first. */
async function nextSteps(u: User): Promise<NextStep[]> {
  const now = Date.now(), soon = now + getSettings()['pass.due_soon_minutes'] * 60_000, fields = { passNo: 1, type: 1, title: 1, status: 1, returnDueAt: 1, returnRequired: 1, sentBack: 1, approvals: 1, updatedAt: 1, createdAt: 1, requesterId: 1 };
  const [passes, records, unfinished] = await Promise.all([
    c.gate_passes.find({ $or: [{ requesterId: u.id }, ...(u.employeeId ? [{ 'employee.employeeId': u.employeeId }] : [])], status: { $in: ['DRAFT', 'ACTIVE', ...PENDING_STATUSES] }, type: { $ne: 'TEMPORARY_GUARDROOM' } }, { projection: fields }).sort({ _id: -1 }).limit(100).toArray(),
    c.gate_passes.find({ type: 'TEMPORARY_GUARDROOM', recipients: u.id, 'acknowledged.userId': { $ne: u.id }, status: { $ne: 'CANCELLED' }, createdAt: { $gt: new Date(now - 30 * 86_400_000) } }, { projection: fields }).sort({ _id: -1 }).limit(5).toArray(),
    c.saved_items.find({ userId: u.id, kind: 'DRAFT', passId: 0 }, { projection: { type: 1, updatedAt: 1 } }).sort({ updatedAt: -1 }).toArray()]);
  const step = (kind: NextStep['kind'], p: any, at: Date | null, note: string | null = null): NextStep => ({ kind, type: p.type, passId: p._id, passNo: p.passNo, title: p.title, at, note });
  const steps = passes.flatMap((p): NextStep[] => {
    if (p.status === 'DRAFT') return p.requesterId !== u.id ? [] : [p.sentBack ? step('SENT_BACK', p, p.sentBack.at, p.sentBack.note) : step('DRAFT', p, p.createdAt)];
    if (p.status === 'ACTIVE') return !p.returnRequired || !p.returnDueAt || p.returnDueAt.getTime() > soon ? [] : [step(p.returnDueAt.getTime() < now ? 'OVERDUE' : 'DUE_SOON', p, p.returnDueAt)];
    const a = p.approvals.find((x: any) => x.status === 'PENDING'), due = a && respondBy(a);
    return due && due.getTime() < now ? [step('APPROVER_LATE', p, due)] : [];
  });
  const order: NextStep['kind'][] = ['OVERDUE', 'SENT_BACK', 'DUE_SOON', 'ACKNOWLEDGE', 'APPROVER_LATE', 'UNFINISHED', 'DRAFT'];
  return [...steps, ...records.map((p) => step('ACKNOWLEDGE', p, p.createdAt)), ...unfinished.map((x): NextStep => ({ kind: 'UNFINISHED', type: x.type, passId: null, passNo: null, title: null, at: x.updatedAt, note: null }))]
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).slice(0, 6);
}

route('GET /dashboard', {
  summary: 'Role-based summary. Sections appear only for permissions held.',
  handler: async ({ user }): Promise<Dashboard> => {
    const all = can(user, 'pass.view.all'), scoped = all || can(user, 'pass.view.department');
    const departments = all ? {} : { departmentId: { $in: user.departmentIds } }, now = new Date(), month = new Date(now.getTime() - 30 * 86_400_000), recent = { $gt: ['$createdAt', month] };
    const open = [...PENDING_STATUSES, 'ISSUED', 'ACTIVE'], firstDay = day(today(), -13);
    const one = (name: 'gate_passes', match: object, counts: object) => c[name].aggregate([{ $match: match }, { $group: { _id: null, ...counts } }, { $unset: '_id' }]).toArray().then(([r]) => r ?? Object.fromEntries(Object.keys(counts).map((k) => [k, 0])));
    const sum = (value: object, ...cond: object[]) => ({ $sum: { $cond: [{ $and: cond }, value, 0] } }), type = (t: string) => is('type', t), owner = (o: string) => is('details.ownership', o), km = { $ifNull: ['$meter.distance', 0] };
    const line = (value: object, t: string, ...cond: object[]) => sum({ $sum: { $map: { input: '$items', in: value } } }, type(t), ...cond), used = is('status', 'ISSUED', 'ACTIVE', 'COMPLETED');
    const goneOut = { $gt: ['$movementCount', 0] };
    const [next, mine, pending, passes, moved, byType, admin, security, flow, guardroom] = await Promise.all([
      nextSteps(user),
      one('gate_passes', { $or: [{ requesterId: user.id }, ...(user.employeeId ? [{ 'employee.employeeId': user.employeeId, status: { $ne: 'DRAFT' } }] : [])] },
        { pending: when(is('status', ...PENDING_STATUSES)), issued: when(is('status', 'ISSUED')), active: when(is('status', 'ACTIVE')), drafts: when(is('status', 'DRAFT')) }),
      c.gate_passes.countDocuments(assignedTo(user)),
      scoped && one('gate_passes', { ...departments, $or: [{ status: { $in: open } }, { status: { $ne: 'DRAFT' }, createdAt: { $gt: month } }] }, {
        pending: when(is('status', ...PENDING_STATUSES)), issued: when(is('status', 'ISSUED')), outside: when(is('status', 'ACTIVE'), is('type', 'EMPLOYEE')), visitors: when(is('status', 'ACTIVE'), is('type', 'VISITOR')),
        overdue: when(is('status', 'ACTIVE'), is('returnRequired', true), { $ne: ['$returnDueAt', null] }, { $lt: ['$returnDueAt', now] }),
        approved30d: when(is('status', 'ISSUED', 'ACTIVE', 'COMPLETED'), recent), rejected30d: when(is('status', 'REJECTED'), recent) }),
      scoped && c.gate_movements.aggregate([{ $match: { ...departments, occurredAt: { $gte: firstDay } } },
        { $group: { _id: { $dateToString: { date: '$occurredAt', format: '%Y-%m-%d', timezone: '+05:30' } }, entries: when(is('direction', 'IN')), exits: when(is('direction', 'OUT')) } }]).toArray(),
      scoped && c.gate_passes.aggregate([{ $match: { ...departments, status: { $ne: 'DRAFT' }, createdAt: { $gt: month } } }, { $group: { _id: '$type', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $project: { _id: 0, type: '$_id', n: 1 } }]).toArray(),
      can(user, 'system.health') && Promise.all([c.users.countDocuments({ status: 'ACTIVE' }), c.employees.countDocuments({ status: 'ACTIVE' }), c.departments.countDocuments({ isActive: true }), c.gates.countDocuments({ isActive: true }), c.security_incidents.countDocuments({ status: 'OPEN' })])
        .then(([users, employees, departments, gates, openIncidents]) => ({ users, employees, departments, gates, openIncidents })),
      can(user, 'audit.view') && c.audit_logs.aggregate([{ $match: { action: { $in: ['auth.login_failed', 'gate.verify_refused', 'pass.revoked', 'user.status', 'user.reset_link', 'role.update'] } } }, { $sort: { createdAt: -1 } }, { $limit: 8 },
        ...join('users', 'actorId', 'actorName', 'displayName'), { $project: { _id: 0, id: '$_id', action: 1, createdAt: 1, ip: 1, actorName: 1 } }]).toArray(),
      scoped && one('gate_passes', { ...departments, type: { $in: ['VEHICLE', 'RETURNABLE', 'NON_RETURNABLE', 'SCRAP_SELLING', 'SHIPMENT'] }, $or: [{ status: 'ACTIVE' }, { status: { $ne: 'DRAFT' }, createdAt: { $gt: month } }] }, {
        companyOut: when(type('VEHICLE'), owner('COMPANY_VEHICLE'), is('status', 'ACTIVE')), hiredOut: when(type('VEHICLE'), owner('HIRED_VEHICLE'), is('status', 'ACTIVE')), journeysDone: when(type('VEHICLE'), { $gt: ['$meter.endAt', null] }),
        companyKm: sum(km, type('VEHICLE'), owner('COMPANY_VEHICLE')), hiredKm: sum(km, type('VEHICLE'), owner('HIRED_VEHICLE')),
        itemsOut: line({ $cond: [{ $lt: ['$$this.returnedQty', '$$this.quantity'] }, 1, 0] }, 'RETURNABLE', is('status', 'ACTIVE')), returnsLate: when(type('RETURNABLE'), is('status', 'ACTIVE'), { $lt: ['$returnDueAt', now] }),
        nonReturnable: when(type('NON_RETURNABLE'), goneOut), scrap: when(type('SCRAP_SELLING'), goneOut), shipments: when(type('SHIPMENT'), goneOut),
        ...(can(user, 'scrap.finance') && { scrapValue: line({ $ifNull: ['$$this.value', 0] }, 'SCRAP_SELLING', used, goneOut) }),
      }),
      c.gate_passes.aggregate([{ $match: { type: 'TEMPORARY_GUARDROOM', createdAt: { $gt: month }, ...(scoped ? { $or: [departments, { recipients: user.id }] } : { recipients: user.id }) } }, { $sort: { _id: -1 } }, { $limit: 5 }, ...join('gates', 'gateId', 'gateName'),
        { $project: { passNo: 1, title: 1, status: 1, createdAt: 1, gateName: 1, seen: { $in: [user.id, '$acknowledged.userId'] }, mine: { $in: [user.id, '$recipients'] } } }]).toArray(),
    ]);
    const trend = moved && Array.from({ length: 14 }, (_, i) => {
      const d = new Date(firstDay.getTime() + i * 86_400_000 + 5.5 * 3600_000).toISOString().slice(0, 10), m = moved.find((x) => x._id === d);
      return { day: d, entries: m?.entries ?? 0, exits: m?.exits ?? 0 };
    });
    // The database driver does not know the fields of an aggregation, so they are named here once.
    const typed = <K extends keyof Dashboard>(_: K, v: unknown) => (v || null) as Dashboard[K];
    return { next, mine: typed('mine', mine), approvals: { pending }, passes: typed('passes', passes), trend: trend || null, byType: typed('byType', byType), admin: admin || null, security: typed('security', security), flow: typed('flow', flow), guardroom: typed('guardroom', guardroom.map(row)) };
  },
});

// --- Audit -------------------------------------------------------------------------------
route('GET /audit', {
  summary: 'Search the audit log', perm: 'audit.view',
  query: z.object({ ...pageQuery, entityType: z.string().max(40).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() }),
  handler: async ({ query: q }) => {
    const actors = q.q ? await c.users.find({ displayName: contains(q.q) }, { projection: { _id: 1 } }).limit(500).toArray() : [];
    return list('audit_logs', and([q.q && { $or: [{ action: contains(q.q) }, { actorId: { $in: actors.map((a) => a._id) } }, { requestId: q.q }, { entityId: q.q }] }, q.entityType && { entityType: q.entityType }, between('createdAt', q.from, q.to)]),
      { createdAt: -1, _id: -1 }, q, join('users', 'actorId', 'actorName', 'displayName'));
  },
});
route('POST /audit/verify', { summary: 'Check the audit hash chain for tampering', perm: 'audit.view', handler: () => checkAudit() });

// --- Settings ------------------------------------------------------------------------------
route('GET /settings', { summary: 'System settings', perm: 'settings.manage', handler: () => ({ version: settingsVersion(), values: getSettings() }) });
route('PUT /settings', {
  summary: 'Update system settings', perm: 'settings.manage', body: z.object({ version: z.number().int(), reason: z.string().trim().max(300).default(''), values: settingsSchema.partial() }),
  handler: ({ body: { version, reason, values: body }, ...ctx }) => tx(async (t) => {
    const changes = Object.entries(body).filter(([, v]) => v !== undefined);
    const next = { ...getSettings(), ...body };
    const prefixes = PASS_TYPES.map((x) => next[`prefix.${x.toLowerCase() as 'visitor'}`]);
    if (new Set([...prefixes, 'GP']).size !== prefixes.length + 1) throw invalid('Every pass type needs its own prefix. GP belongs to old passes.');
    // The version only moves from the one this administrator saw, so nobody overwrites a change they have not seen.
    const turn = await c.system_settings.updateOne({ _id: 'version' as any, value: version }, { $set: { value: version + 1 } }, t.o);
    if (!turn.matchedCount) throw conflict('Someone else changed the settings. Reload the page and try again.', 'CHANGED');
    for (const [key, value] of changes) await c.system_settings.updateOne({ _id: key as any }, { $set: { value, updatedBy: ctx.user.id, updatedAt: new Date() } }, { ...t.o, upsert: true });
    await live(t, { topic: 'settings' });
    await audit(t, ctx, 'settings.update', 'settings', null, { ...body, ...(reason && { reason }) }, Object.fromEntries(changes.map(([k]) => [k, (getSettings() as any)[k]])));
  }),
});

/** Settings hold no passwords or keys (those stay in the server's environment). The logo is a file id on this server, so it stays behind. */
const PORTABLE = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([k]) => k !== 'branding.logo'));
route('GET /settings/export', {
  summary: 'All settings as a file for another server. Contains no secrets', perm: 'settings.manage',
  handler: async (ctx) => {
    await audit(db, ctx, 'settings.export', 'settings', null);
    return { format: 'gpms-settings-1', exportedAt: new Date(), values: PORTABLE(getSettings() as any) };
  },
});
route('POST /settings/import', {
  summary: 'Apply an exported settings file. Every value is checked as if typed in; unknown keys are refused', perm: 'settings.manage',
  body: z.object({ version: z.number().int(), reason: z.string().trim().min(5, 'Give the reason').max(300), file: z.object({ format: z.literal('gpms-settings-1'), values: z.record(z.string(), z.unknown()) }) }),
  handler: ({ body, ...ctx }) => tx(async (t) => {
    const parsed = settingsSchema.partial().strict().safeParse(PORTABLE(body.file.values));
    if (!parsed.success) throw invalid('This file has settings this server does not accept.', parsed.error.issues.slice(0, 20).map((i) => ({ field: i.path.join('.') || String((i as any).keys?.[0] ?? ''), message: i.message })));
    const next = { ...getSettings(), ...parsed.data };
    const prefixes = PASS_TYPES.map((x) => next[`prefix.${x.toLowerCase() as 'visitor'}`]);
    if (new Set([...prefixes, 'GP']).size !== prefixes.length + 1) throw invalid('Every pass type needs its own prefix. GP belongs to old passes.');
    const turn = await c.system_settings.updateOne({ _id: 'version' as any, value: body.version }, { $set: { value: body.version + 1 } }, t.o);
    if (!turn.matchedCount) throw conflict('Someone else changed the settings. Reload the page and try again.', 'CHANGED');
    const changes = Object.entries(parsed.data).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((getSettings() as any)[k]));
    for (const [key, value] of changes) await c.system_settings.updateOne({ _id: key as any }, { $set: { value, updatedBy: ctx.user.id, updatedAt: new Date() } }, { ...t.o, upsert: true });
    await live(t, { topic: 'settings' });
    await audit(t, ctx, 'settings.import', 'settings', null, { ...Object.fromEntries(changes), reason: body.reason }, Object.fromEntries(changes.map(([k]) => [k, (getSettings() as any)[k]])));
    return { changed: changes.map(([k]) => k) };
  }),
});
route('GET /settings/history', {
  summary: 'Who changed which settings, when and why', perm: 'settings.manage', query: z.object(pageQuery),
  handler: ({ query: q }) => list('audit_logs', { action: { $in: ['settings.update', 'settings.import'] } }, { createdAt: -1, _id: -1 }, q,
    [...join('users', 'actorId', 'actorName', 'displayName'), { $project: { action: 1, createdAt: 1, actorName: 1, after: 1, before: 1 } }]),
});

route('POST /settings/test-email', {
  summary: 'Send a test email to my own address', perm: 'settings.manage',
  handler: async ({ user, requestId, ip }) => {
    await sharedLimit('test-email:' + user.id, 5, 900);
    if (!mailConfigured()) throw invalid('Email is not set up on the server. Set MAIL_FROM and either SMTP_URL or the Microsoft settings.');
    if (!user.email) throw invalid('Your account has no email address.');
    const error = await sendMail(user.email, tr('GPMS test email'), tr('Email from the Gate Pass Management System is working.')).then(() => null, (e) => String(e.code ?? 'ERROR'));
    await audit(db, { user, requestId, ip }, 'settings.test_email', 'settings', null, { ok: !error, error });
    if (error) throw new AppError(502, 'EMAIL_FAILED', 'The mail server did not accept the message ({error}). Check the server settings.', undefined, { error });
    return { sentTo: user.email };
  },
});

// --- Health and public branding --------------------------------------------------------------
route('GET /health/live', { summary: 'Process is running', public: true, handler: () => ({ status: 'ok' }) });
route('GET /health/ready', {
  summary: 'Database is reachable', public: true,
  handler: async ({ res }) => { try { await database.command({ ping: 1 }); return { status: 'ok' }; } catch { res.status(503); return { status: 'unavailable' }; } },
});
route('GET /health', {
  summary: 'Detailed system health', perm: 'system.health',
  handler: async (): Promise<Health> => {
    const start = performance.now();
    await database.command({ ping: 1 });
    const databaseMs = Math.round((performance.now() - start) * 10) / 10;
    const [notScanned, quarantined, stats, queuedEvents, failedDeliveries, waiting, failures] = await Promise.all([stored.countDocuments({ 'metadata.scan': { $exists: false } }), stored.countDocuments({ 'metadata.scan': 'INFECTED' }), database.stats(), c.app_events.countDocuments({ processedAt: null }), c.notifications.countDocuments({ 'email.status': 'FAILED' }), unsealed(1000),
      c.notifications.find({ 'email.lastError': { $type: 'string' } }, { projection: { title: 1, email: 1 } }).sort({ createdAt: -1 }).limit(10).toArray()]);
    const status = Object.fromEntries((await c.system_status.find().toArray()).map(({ _id, ...s }) => [_id, s]));
    const backupAge = status.backup ? Date.now() - status.backup.at.getTime() : null;
    return { databaseBytes: stats.storageSize + stats.indexSize, queuedEvents, failedDeliveries, unsealedAudit: waiting.length, failures: failures.map(({ email, ...n }) => ({ ...row(n), ...email })),
      databaseMs, uptimeSeconds: Math.round(process.uptime()), memoryMb: Math.round(process.memoryUsage().rss / 1048576), dbConnections: connections, liveClients: liveClients(), emailConfigured: mailConfigured(), virusScanner: scannerConfigured(), pushConfigured: pushConfigured(), notScanned, quarantined,
      deploymentMode: config.DEPLOYMENT_MODE, gateMovements: config.gateMovements,
      lastBackupAt: status.backup?.at ?? null, backupLate: backupAge === null || backupAge > 26 * 3_600_000, auditCheck: status.audit ?? null };
  },
});
route('GET /branding', { summary: 'Company name and language for the sign-in page', public: true, handler: () => ({ companyName: getSettings()['branding.company_name'], language: getSettings()['language.default'], registration: getSettings()['auth.registration'], google: googleConfigured() }) });
route('GET /branding/logo', {
  summary: 'Company logo', public: true,
  handler: ({ res }) => { const logo = getLogo(); res.set({ 'Content-Type': logo && logo[0] === 0xff ? 'image/jpeg' : 'image/png', 'Cache-Control': 'public, max-age=300' }).send(logo ?? readFileSync(config.LOGO_PATH)); },
});
route('GET /openapi.json', { summary: 'This API description', handler: ({ res, user }) => { if (!can(user, 'system.health')) throw forbidden(); res.json(openApi()); } });
