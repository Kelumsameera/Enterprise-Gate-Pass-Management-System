// My Profile. Everything here works on the signed-in account only; no request names another user.
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { c, tx } from '../database/db.ts';
import { route } from '../middleware/route.ts';
import { sharedLimit } from '../middleware/rate-limit.ts';
import { audit } from '../services/audit.ts';
import { emit } from '../services/events.ts';
import { begin, googleConfigured } from '../services/google.ts';
import { mailConfigured, sendMail } from '../services/mail.ts';
import { sha256, safeEqual, verifyPassword } from '../utils/crypto.ts';
import { conflict, invalid } from '../utils/errors.ts';
import { localName, tr } from '../utils/language.ts';

const photoOf = async (userId: number, employeeId: number | null) =>
  ((await c.attachments.findOne({ userId }, { projection: { _id: 1 } })) ?? (employeeId && (await c.attachments.findOne({ employeeId }, { projection: { _id: 1 } }))) ?? null)?._id ?? null;

route('GET /profile', {
  summary: 'My own account and employee details',
  handler: async ({ user }) => {
    const [u, [e], gates, photoId, own] = await Promise.all([c.users.findOne({ _id: user.id }),
      c.employees.aggregate([{ $match: { _id: user.employeeId } }, { $lookup: { from: 'departments', localField: 'departmentId', foreignField: '_id', as: 'd', pipeline: [{ $project: { name: localName() } }] } }]).toArray(),
      c.gates.find({ _id: { $in: user.gateIds } }).sort({ name: 1 }).toArray(), photoOf(user.id, user.employeeId), c.attachments.findOne({ userId: user.id }, { projection: { _id: 1 } })]);
    return { username: user.username, displayName: user.displayName, email: user.email, roles: user.roles.map((r) => r.name), employeeNo: e?.employeeNo ?? null, fullName: e?.fullName ?? null, designation: e?.designation ?? null, departmentName: e?.d[0]?.name ?? null,
      phone: e ? e.phone ?? null : u!.phone ?? null, gates: gates.map((g) => ({ name: g.name, nameSi: g.nameSi })), photoId, ownPhoto: !!own, version: u!.profileVersion ?? 0, emailAvailable: mailConfigured(), google: !!u!.googleSub, googleAvailable: googleConfigured(), hasPassword: !!u!.passwordHash, pendingEmail: u!.emailChange?.expiresAt > new Date() ? u!.emailChange.email : null };
  },
});
route('PATCH /profile', {
  summary: 'Change my display name and phone number',
  body: z.strictObject({ displayName: z.string().trim().min(1, 'Required').max(120), phone: z.string().trim().max(40).regex(/^[\d +()-]*$/, 'Use numbers, spaces and +'), version: z.number().int() }),
  handler: ({ body: b, ...ctx }) => tx(async (t) => {
    const before = await c.users.findOneAndUpdate({ _id: ctx.user.id, profileVersion: b.version || { $in: [0, null] } } as any, { $set: { displayName: b.displayName, updatedAt: new Date(), profileVersion: b.version + 1, ...(!ctx.user.employeeId && { phone: b.phone || null }) } }, t.o);
    if (!before) throw conflict('Your profile was changed somewhere else. Reload the page and try again.', 'CHANGED');
    // The employee record is the only place for an employee's phone number.
    if (ctx.user.employeeId) await c.employees.updateOne({ _id: ctx.user.employeeId }, { $set: { phone: b.phone || null, updatedAt: new Date() } }, t.o);
    await audit(t, ctx, 'profile.update', 'user', ctx.user.id, { displayName: b.displayName, phoneChanged: true }, { displayName: before.displayName });
  }),
});

// Password links go to this address, so a new one has to be proved first.
route('POST /profile/email', {
  summary: 'Ask to change my email address; a code is sent to the new one', body: z.object({ email: z.email('Enter an email address').max(200), password: z.string().max(200) }),
  handler: async ({ body, ...ctx }) => {
    const { user } = ctx;
    await sharedLimit('email-change:' + user.id, 5, 900);
    if (!mailConfigured()) throw invalid('Email is not set up on this server. Ask HR or an administrator to change your address.');
    if (!(await verifyPassword(body.password, (await c.users.findOne({ _id: user.id }))!.passwordHash))) throw invalid('Current password is incorrect.', [{ field: 'password', message: 'Incorrect' }]);
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await c.users.updateOne({ _id: user.id }, { $set: { emailChange: { email: body.email, hash: sha256(`${user.id}:${code}`), tries: 0, expiresAt: new Date(Date.now() + 15 * 60_000) } } });
    await sendMail(body.email, tr('Confirm your email address'), tr('Enter this code in your profile within 15 minutes:') + `\n\n${code}`).catch(() => { throw invalid('The message could not be sent to this address.'); });
    await tx((t) => audit(t, ctx, 'profile.email_requested', 'user', user.id));
  },
});
route('POST /profile/email/confirm', {
  summary: 'Confirm my new email address with the code', body: z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6 digits') }),
  handler: async ({ body, ...ctx }) => {
    await sharedLimit('email-confirm:' + ctx.user.id, 10, 900);
    const u = await c.users.findOneAndUpdate({ _id: ctx.user.id, 'emailChange.expiresAt': { $gt: new Date() }, 'emailChange.tries': { $lt: 5 } }, { $inc: { 'emailChange.tries': 1 } });
    if (!u || !safeEqual(u.emailChange.hash, sha256(`${ctx.user.id}:${body.code}`))) throw invalid('That code is not correct or has expired.', [{ field: 'code', message: 'Incorrect' }]);
    await tx(async (t) => {
      await c.users.updateOne({ _id: ctx.user.id }, { $set: { email: u.emailChange.email, updatedAt: new Date() }, $unset: { emailChange: 1 } }, t.o);
      await emit(t, 'ACCOUNT_SECURITY', [ctx.user.id], { note: 'Your email address was changed.' });
      await audit(t, ctx, 'profile.email_changed', 'user', ctx.user.id);
    });
  },
});

route('POST /profile/google', {
  summary: 'Start connecting my Google account; returns the address to open', body: z.object({ password: z.string().min(1).max(200) }),
  handler: async ({ body, user, req, res }) => {
    await sharedLimit('chpw:' + user.id, 10, 900);
    if (!googleConfigured()) throw conflict('Google sign-in is not set up.');
    if (!(await verifyPassword(body.password, (await c.users.findOne({ _id: user.id }))!.passwordHash))) throw invalid('Current password is incorrect.');
    return { url: begin(req, res, '/profile', user.id) };
  },
});
route('DELETE /profile/google', {
  summary: 'Disconnect my Google account',
  handler: (ctx) => tx(async (t) => {
    const r = await c.users.updateOne({ _id: ctx.user.id, passwordHash: { $ne: null } }, { $unset: { googleSub: '' } }, t.o);
    if (!r.matchedCount) throw conflict('Set a password first. Otherwise you could not sign in.');
    await emit(t, 'ACCOUNT_SECURITY', [ctx.user.id], { note: 'Your Google account was disconnected.' });
    await audit(t, ctx, 'auth.google_disconnected', 'user', ctx.user.id);
  }),
});
