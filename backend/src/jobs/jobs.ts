// Background work. Every job is safe to run twice, on several servers, and safe to stop at any point.
import { MANDATORY_EVENTS, PENDING_STATUSES } from '../../../shared/domain.ts';
import { translate, type Language } from '../../../shared/i18n.ts';
import { config } from '../config/config.ts';
import { c, db, lease, nextId, tx } from '../database/db.ts';
import { usersWith } from '../services/access.ts';
import { audit, checkAudit, sealAudit } from '../services/audit.ts';
import { emit, live } from '../services/events.ts';
import { readFile, stored } from '../services/files.ts';
import { mailConfigured, sendMail } from '../services/mail.ts';
import { scanFile, scannerConfigured } from '../services/scan.ts';
import { localTime } from '../services/pdf.ts';
import { push, pushConfigured } from '../services/push.ts';
import { getSettings } from '../services/settings.ts';
import { decrypt } from '../utils/crypto.ts';
import { eventInfo, expirePasses, holders, lockPass, type Approval } from '../workflows/lifecycle.ts';

const fill = (s: string, p: any) => s.replace(/\{(\w+)\}/g, (_, k) => String(p[k] ?? ''));
/** Event details in one language. Text typed by people has no translation and stays as written. */
const details = (p: any, l: Language) => ({ ...p, type: p.type && translate(l, p.type.toLowerCase()).replace('non_', 'non-').replaceAll('_', ' '), severity: p.severity && translate(l, p.severity.toLowerCase()), note: p.note && translate(l, p.note), movement: p.movement && translate(l, p.movement), at: p.at && localTime(p.at), gate: (l === 'si' && p.gateSi) || p.gate, department: (l === 'si' && p.departmentSi) || p.department, reason: (l === 'si' && p.reasonSi) || p.reason, step: (l === 'si' && p.stepSi) || p.step });

/** Turns outbox events into in-app notifications and queued email. The unique (event, user) key prevents duplicates. */
export async function processEvents() {
  if (!(await c.app_events.findOne({ processedAt: null }, { projection: { _id: 1 } }))) return 0;
  let done = 0;
  await lease('events', 60, async () => {
    const events = await c.app_events.find({ processedAt: null }).sort({ _id: 1 }).limit(100).toArray();
    const templates = new Map((await c.notification_templates.find().toArray()).map((t) => [t._id as unknown as string, t]));
    const users = new Map((await c.users.find({ _id: { $in: events.flatMap((e) => e.userIds) }, status: 'ACTIVE' }, { projection: { email: 1, emailPreferences: 1 } }).toArray()).map((u) => [u._id, u]));
    const reachable = new Set(pushConfigured() ? await c.push_devices.distinct('userId', { userId: { $in: [...users.keys()] } }) : []);
    for (const e of events) {
      const tpl = templates.get(e.type), en = details(e.payload, 'en'), si = details(e.payload, 'si'), now = new Date(), docs = [];
      for (const userId of tpl ? e.userIds : []) {
        const u = users.get(userId);
        if (!u) continue;
        const wanted = u.email && ((MANDATORY_EVENTS.includes(e.type) ? null : u.emailPreferences?.[e.type]) ?? tpl!.emailEnabled);
        docs.push({ _id: await nextId('notifications', 50), eventId: e._id, userId, type: e.type, title: fill(tpl!.title, en), body: fill(tpl!.body, en), titleSi: fill(tpl!.titleSi, si), bodySi: fill(tpl!.bodySi, si),
          link: e.payload.link ?? (e.payload.passId ? `/passes/${e.payload.passId}` : null), readAt: null, createdAt: now,
          email: wanted ? { status: mailConfigured() ? 'PENDING' : 'NOT_CONFIGURED', attempts: 0, nextAttemptAt: now, lastError: null, sentAt: null } : null,
          ...(reachable.has(userId) && e.type !== 'GATE_MOVEMENT' && { push: { status: 'PENDING', attempts: 0, nextAttemptAt: now } }) });
      }
      if (docs.length) await c.notifications.insertMany(docs, { ordered: false }).catch((err) => { if (err.code !== 11000) throw err; });
      await c.app_events.updateOne({ _id: e._id }, { $set: { processedAt: now } });
      await live(db, { topic: 'notifications', users: e.userIds });
      done++;
    }
  });
  return done;
}

const MAX_ATTEMPTS = 6;
/** Claims one email at a time, so a crash can delay a message but not lose it. */
export async function sendEmails() {
  if (!mailConfigured()) return 0;
  for (let n = 0; n < 50; n++) {
    const now = new Date();
    const d = await c.notifications.findOneAndUpdate({ 'email.status': 'PENDING', 'email.nextAttemptAt': { $lte: now } }, [{ $set: {
      'email.attempts': { $add: ['$email.attempts', 1] }, 'email.nextAttemptAt': { $add: [now, { $multiply: [60_000, { $pow: [2, '$email.attempts'] }] }] } } }], { sort: { 'email.nextAttemptAt': 1 }, returnDocument: 'after' });
    if (!d) return n;
    const u = await c.users.findOne({ _id: d.userId }), si = (u?.language ?? getSettings()['language.default']) === 'si';
    const done = (set: object) => c.notifications.updateOne({ _id: d._id }, { $set: set });
    if (!u?.email) { await done({ 'email.status': 'FAILED', 'email.lastError': 'The account has no email address' }); continue; }
    try {
      await sendMail(u.email, si ? d.titleSi : d.title, (si ? d.bodySi : d.body) + (d.link ? `\n\n${config.appUrl}${d.link}` : ''), String(d._id));
      await done({ 'email.status': 'SENT', 'email.sentAt': new Date(), 'email.lastError': null });
    } catch (e: any) {
      await done({ 'email.status': d.email.attempts >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING', 'email.lastError': String(e.message).slice(0, 300) });
    }
  }
  return 50;
}

/** Short messages to the devices of a person. Only the title is sent: a lock screen can be read by others. */
export async function sendPushes() {
  if (!pushConfigured()) return 0;
  for (let n = 0; n < 50; n++) {
    const now = new Date();
    const d = await c.notifications.findOneAndUpdate({ 'push.status': 'PENDING', 'push.nextAttemptAt': { $lte: now } }, [{ $set: {
      'push.attempts': { $add: ['$push.attempts', 1] }, 'push.nextAttemptAt': { $add: [now, { $multiply: [30_000, { $pow: [2, '$push.attempts'] }] }] } } }], { sort: { 'push.nextAttemptAt': 1 }, returnDocument: 'after' });
    if (!d) return n;
    const done = (status: string) => c.notifications.updateOne({ _id: d._id }, { $set: { 'push.status': status } });
    const u = await c.users.findOne({ _id: d.userId, status: 'ACTIVE' });
    // Read already, or too old to interrupt anyone.
    if (!u || d.readAt || d.clearedAt || now.getTime() - d.createdAt.getTime() > 4 * 3600_000) { await done('SKIPPED'); continue; }
    const devices = await c.push_devices.aggregate([{ $match: { userId: d.userId } }, { $lookup: { from: 'sessions', localField: 'sessionId', foreignField: '_id', as: 's', pipeline: [{ $project: { revokedAt: 1 } }] } }]).toArray();
    const title = (u.language ?? getSettings()['language.default']) === 'si' ? d.titleSi : d.title;
    const results = await Promise.all(devices.map(async (x) => {
      // Signed out from another device or by an administrator: nothing more goes to this browser.
      const r = !x.s[0] || x.s[0].revokedAt ? 'gone' : await push(JSON.parse(decrypt(x.dataEnc)), { title, link: d.link, tag: String(d._id) }).catch(() => 'refused' as const);
      if (r === 'gone') await c.push_devices.deleteOne({ _id: x._id });
      return r;
    }));
    if (results.includes('retry') && d.push.attempts < 5) continue; // a device that has it already replaces the message by its tag
    await done(results.includes('sent') ? 'SENT' : results.every((r) => r === 'gone') ? 'SKIPPED' : 'FAILED');
  }
  return 50;
}

async function returnReminders() {
  const state = (p: any) => {
    const left = p.returnDueAt ? p.returnDueAt.getTime() - Date.now() : Infinity;
    if (p.status !== 'ACTIVE' || !p.returnRequired) return null;
    return left < 0 ? (p.overdueNotifiedAt ? null : 'late') : left < getSettings()['pass.due_soon_minutes'] * 60_000 && !p.dueSoonNotifiedAt ? 'soon' : null;
  };
  const rows = await c.gate_passes.find({ status: 'ACTIVE', returnRequired: true, overdueNotifiedAt: null, returnDueAt: { $lt: new Date(Date.now() + getSettings()['pass.due_soon_minutes'] * 60_000) } },
    { projection: { status: 1, returnRequired: 1, returnDueAt: 1, overdueNotifiedAt: 1, dueSoonNotifiedAt: 1 } }).toArray();
  for (const r of rows.filter(state).slice(0, 200)) await tx(async (t) => {
    const p = await lockPass(t, r._id), due = state(p);
    if (!due) return;
    const approvers = due === 'late' ? p.approvals.flatMap((a) => (a.status === 'APPROVED' && a.decidedBy) || []) : [];
    p[due === 'late' ? 'overdueNotifiedAt' : 'dueSoonNotifiedAt'] = new Date();
    await emit(t, due === 'late' ? 'RETURN_OVERDUE' : 'RETURN_DUE_SOON', [...holders(p), ...approvers], eventInfo(p));
    await live(t, { topic: 'movements', departmentId: p.departmentId, gateId: p.gateId, users: holders(p) });
  });
}

async function approvalReminders() {
  const past = (a: Approval, hours: number | null) => !!hours && Date.now() - a.activatedAt!.getTime() > hours * 3600_000;
  const remind = (a: Approval) => a.status === 'PENDING' && !a.remindedAt && past(a, a.remindAfterHours), escalate = (a: Approval) => a.status === 'PENDING' && !a.escalatedAt && past(a, a.escalateAfterHours);
  const waiting = await c.gate_passes.find({ status: { $in: PENDING_STATUSES } }, { projection: { approvals: 1 } }).toArray();
  for (const w of waiting.filter((p) => p.approvals.some((a: Approval) => remind(a) || escalate(a))).slice(0, 200)) await tx(async (t) => {
    const p = await lockPass(t, w._id);
    for (const a of p.approvals) {
      const up = escalate(a), again = remind(a);
      if (again) a.remindedAt = new Date();
      if (up) {
        a.escalatedAt = new Date();
        // Only people who may decide: a role without that right could open the request but do nothing with it.
        const more = await usersWith(t, 'approval.decide', { roleIds: a.escalationRoleId, status: 'ACTIVE', _id: { $nin: [...holders(p), ...a.assignees] } });
        a.assignees.push(...more.map((u) => u._id));
      }
      if (up || again) await emit(t, 'APPROVAL_REQUIRED', a.assignees, eventInfo(p));
    }
  });
}
/** Checks files that were stored before a scanner was set up. An infected one goes into quarantine and opens an incident. */
export const scanStored = () => lease('scan-stored', 600, async () => {
  if (!scannerConfigured()) return;
  for (const f of await stored.find({ 'metadata.scan': { $exists: false } }, { projection: { _id: 1 } }).limit(25).toArray()) {
    const found = await scanFile(await readFile(f._id));
    if (!found) return; // the scanner does not answer; the next run tries again
    await tx(async (t) => {
      const { modifiedCount } = await stored.updateOne({ _id: f._id, 'metadata.scan': { $exists: false } }, { $set: { 'metadata.scan': found.virus ? 'INFECTED' : 'CLEAN', 'metadata.scannedAt': new Date(), ...(found.virus && { 'metadata.virus': found.virus }) } }, t.o);
      const a = modifiedCount && found.virus ? await c.attachments.findOne({ fileId: f._id }, t.o) : null;
      if (!a) return;
      const title = 'Virus found in a stored file', severity = 'HIGH';
      await t.add('security_incidents', { _id: await nextId('security_incidents'), title, description: `${a.filename}: ${found.virus}`, severity, gateId: null, passId: a.passId ?? null, status: 'OPEN', reportedBy: a.uploadedBy ?? a.userId ?? null, createdAt: new Date(), resolution: null, resolvedBy: null, resolvedAt: null });
      await emit(t, 'SECURITY_INCIDENT', (await usersWith(t, 'incident.manage')).map((u) => u._id), { title, severity, link: '/incidents' });
      await audit(t, null, 'attachment.quarantined', 'attachment', a._id, { filename: a.filename, virus: found.virus });
      await live(t, { topic: 'incidents' });
    });
  }
});
export const sweep = () => lease('sweep', 120, async () => {
  await expirePasses();
  await returnReminders();
  await approvalReminders();
});

/** Once a day one server checks the whole audit chain; a broken chain shows in System health. */
export const auditCheck = () => lease('audit-check', 1800, async () => {
  const last = await c.system_status.findOne({ _id: 'audit' });
  if (!last || Date.now() - last.at.getTime() > 86_400_000) await checkAudit();
});

const timers: NodeJS.Timeout[] = [];
const running = new Set<Promise<unknown>>();
export function startJobs() {
  const every = (seconds: number, name: string, fn: () => Promise<unknown>) => {
    let busy = false;
    const run = () => {
      if (busy) return;
      busy = true;
      const p: Promise<unknown> = fn().catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'job failed', job: name, error: e.message }))).finally(() => { busy = false; running.delete(p); });
      running.add(p);
    };
    timers.push(setInterval(run, seconds * 1000));
    run();
  };
  every(2, 'events', processEvents);
  every(10, 'email', sendEmails);
  every(5, 'push', sendPushes);
  every(15, 'audit-seal', sealAudit);
  every(30, 'sweep', sweep);
  every(3600, 'audit-check', auditCheck);
  every(300, 'scan-stored', scanStored);
}
export async function stopJobs() {
  timers.forEach(clearInterval);
  await Promise.allSettled([...running]);
}
