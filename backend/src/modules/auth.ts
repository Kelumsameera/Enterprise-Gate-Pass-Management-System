import type { Request, Response } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from '../config/config.ts';
import { PASS_TYPES } from '../../../shared/domain.ts';
import { LANGUAGES } from '../../../shared/i18n.ts';
import { c, db, nextId, tx, type Tx } from '../database/db.ts';
import { ADMINISTRATIVE, adminMfaRequired, can, mfaMissing, route, type Actor } from '../middleware/route.ts';
import { sharedLimit } from '../middleware/rate-limit.ts';
import { clearCookie, startSession } from '../middleware/session.ts';
import { audit } from '../services/audit.ts';
import { emit } from '../services/events.ts';
import { mailConfigured, sendMail } from '../services/mail.ts';
import { getSettings } from '../services/settings.ts';
import { decrypt, encrypt, hashPassword, newTotpSecret, randomToken, sha256, verifyPassword, verifyTotp } from '../utils/crypto.ts';
import { AppError, conflict, forbidden, invalid } from '../utils/errors.ts';
import { tr } from '../utils/language.ts';

export const password = z.string().min(12, 'Use at least 12 characters').max(200);
const MAX_FAILS = 5, LOCK_MINUTES = 15;
const badLogin = () => new AppError(401, 'BAD_CREDENTIALS', 'Username or password is incorrect, or the account is locked or inactive.');

/** Creates a one-time link for setting a password; earlier links stop working. */
export async function passwordLink(t: Tx, userId: number, hours: number) {
  const token = randomToken();
  await c.password_tokens.updateMany({ userId, usedAt: null }, { $set: { usedAt: new Date() } }, t.o);
  await t.add('password_tokens', { _id: await nextId('password_tokens'), userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + hours * 3600_000), usedAt: null, createdAt: new Date() });
  return `${config.appUrl}/set-password#${token}`; // fragment: never sent to servers or written to access logs
}
export const revokeSessions = (t: Tx, userId: number, exceptId = 0) =>
  c.sessions.updateMany({ userId, revokedAt: null, _id: { $ne: exceptId } }, { $set: { revokedAt: new Date() } }, t.o);
export const byName = (username: string) => ({ nameKey: username.toLowerCase() });

/** Checks an authenticator code and consumes its time step so it cannot be replayed. */
export async function consumeMfa(u: { _id: number; mfaSecretEnc: string; mfaLastStep: number }, code: string) {
  const step = verifyTotp(decrypt(u.mfaSecretEnc), code, u.mfaLastStep);
  return !!step && (await c.users.updateOne({ _id: u._id, mfaLastStep: { $lt: step } }, { $set: { mfaLastStep: step } })).modifiedCount === 1;
}

export const isOpen = (u: any) => u.status === 'ACTIVE' && !(u.lockedUntil > new Date());
/** Counts a failed sign-in, locks the account after too many, and returns the error to throw. */
export async function failed(u: any, actor: Actor, reason: string) {
  if (u && isOpen(u)) await c.users.updateOne({ _id: u._id }, [{ $set: { failedLogins: { $add: ['$failedLogins', 1] } } },
    { $set: { lockedUntil: { $cond: [{ $eq: [{ $mod: ['$failedLogins', MAX_FAILS] }, 0] }, new Date(Date.now() + LOCK_MINUTES * 60_000), null] } } }]);
  await audit(db, actor, 'auth.login_failed', 'user', u?._id, { reason });
  return badLogin();
}
export async function enter(userId: number, req: Request, res: Response, requestId: string, method?: string) {
  await c.users.updateOne({ _id: userId }, { $set: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
  await startSession(userId, req, res);
  await audit(db, { requestId, ip: req.ip ?? '', user: { id: userId } }, 'auth.login', 'user', userId, method && { method });
}

route('POST /auth/login', {
  summary: 'Sign in and start a session', public: true,
  body: z.object({ username: z.string().trim().min(1).max(100), password: z.string().min(1).max(200), code: z.string().trim().max(10).optional() }),
  handler: async ({ body, req, res, ip, requestId }) => {
    await sharedLimit('login:' + ip, 30, 300);
    const u = await c.users.findOne(byName(body.username));
    const actor = { requestId, ip, user: u ? { id: u._id } : undefined };
    const passwordOk = await verifyPassword(body.password, u?.passwordHash);
    const open = u && isOpen(u);
    const fail = (reason: string) => failed(u, actor, reason);
    if (!open || !passwordOk) throw await fail(!u ? 'unknown user' : !open ? 'locked or inactive' : 'wrong password');
    if (u.mfaEnabled) {
      if (!body.code) throw new AppError(401, 'MFA_REQUIRED', 'Enter the code from your authenticator app.');
      if (!(await consumeMfa(u as any, body.code))) throw await fail('wrong code');
    }
    await enter(u._id, req, res, requestId);
    return { ok: true };
  },
});

route('POST /auth/logout', {
  summary: 'End the current session',
  handler: async ({ res, user, requestId, ip }) => {
    await c.sessions.updateOne({ _id: res.locals.session.id }, { $set: { revokedAt: new Date() } });
    await c.push_devices.deleteMany({ sessionId: res.locals.session.id });
    await audit(db, { user, requestId, ip }, 'auth.logout', 'user', user.id);
    clearCookie(res);
  },
});

route('GET /auth/me', {
  summary: 'Current user, permissions, CSRF token and public settings',
  handler: async ({ user, res }) => {
    const s = getSettings();
    const photos = await c.attachments.find({ $or: [{ userId: user.id }, ...(user.employeeId ? [{ employeeId: user.employeeId }] : [])] }, { projection: { userId: 1 } }).toArray();
    return { user, photoId: (photos.find((p) => p.userId) ?? photos[0])?._id ?? null, mfaSetupRequired: mfaMissing(user), csrfToken: res.locals.session.csrfToken, settings: {
      companyName: s['branding.company_name'], accent: s['branding.accent'], manualLookup: s['gate.allow_manual_lookup'], gateMovements: config.gateMovements, language: s['language.default'], terms: s['language.terms'],
      contact: s['branding.contact'], logo: s['branding.logo'], modules: Object.fromEntries(PASS_TYPES.map((t) => [t, s[`modules.${t.toLowerCase() as 'visitor'}`]])), requiredFields: s['fields.required'],
      lists: { vehicle_types: s['lists.vehicle_types'], scrap_categories: s['lists.scrap_categories'], units: s['lists.units'] },
    } };
  },
});

route('PUT /auth/language', {
  summary: 'Save my language', body: z.object({ language: z.enum(LANGUAGES) }),
  handler: async ({ user, body }) => { await c.users.updateOne({ _id: user.id }, { $set: { language: body.language } }); },
});

route('POST /auth/forgot-password', {
  summary: 'Email a reset link when the account exists and email is configured', public: true,
  body: z.object({ username: z.string().trim().min(1).max(100) }),
  handler: async ({ body, ip, requestId }) => {
    await sharedLimit('forgot:' + ip, 5, 900);
    await sharedLimit('forgot-user:' + body.username.toLowerCase(), 3, 900);
    if (mailConfigured()) {
      const u = await c.users.findOne({ ...byName(body.username), status: 'ACTIVE', email: { $ne: null } });
      if (u) {
        const link = await tx(async (t) => {
          await audit(t, { ip, requestId }, 'auth.reset_requested', 'user', u._id);
          return passwordLink(t, u._id, 1);
        });
        // Not awaited, so response time does not reveal whether the account exists.
        sendMail(u.email, tr('Reset your GPMS password', {}, u.language ?? undefined), [tr('Use this link within 1 hour to set a new password:', {}, u.language ?? undefined), link, tr('If you did not ask for this, ignore this message.', {}, u.language ?? undefined)].join('\n\n'))
          .catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'reset email failed', error: e.message, requestId })));
      }
    }
    return { emailAvailable: mailConfigured() };
  },
});

route('POST /auth/set-password', {
  summary: 'Set a password with a one-time link', public: true,
  body: z.object({ token: z.string().min(20).max(100), password }),
  handler: async ({ body, ip, requestId }) => {
    await sharedLimit('setpw:' + ip, 10, 900);
    const hash = await hashPassword(body.password);
    await tx(async (t) => {
      const k = await c.password_tokens.findOneAndUpdate({ tokenHash: sha256(body.token), usedAt: null, expiresAt: { $gt: new Date() } }, { $set: { usedAt: new Date() } }, t.o);
      if (!k) throw invalid('This link has expired or was already used. Ask for a new one.');
      const n = await c.users.updateOne({ _id: k.userId, status: { $ne: 'SUSPENDED' } }, { $set: { passwordHash: hash, status: 'ACTIVE', failedLogins: 0, lockedUntil: null, updatedAt: new Date() }, $unset: { googleSub: '' } }, t.o); // a recovered account is not left open to someone else's Google account
      if (!n.matchedCount) throw invalid('This account is suspended.');
      await revokeSessions(t, k.userId);
      await emit(t, 'ACCOUNT_SECURITY', [k.userId], { note: 'Your password was changed.' });
      await audit(t, { ip, requestId, user: { id: k.userId } }, 'auth.password_set', 'user', k.userId);
    });
    return { ok: true };
  },
});

route('POST /auth/change-password', {
  summary: 'Change own password and sign out other sessions',
  body: z.object({ current: z.string().max(200), password }),
  handler: async ({ body, user, res, ip, requestId }) => {
    await sharedLimit('chpw:' + user.id, 10, 900);
    const u = await c.users.findOne({ _id: user.id });
    if (!(await verifyPassword(body.current, u!.passwordHash))) throw invalid('Current password is incorrect.');
    const hash = await hashPassword(body.password);
    await tx(async (t) => {
      await c.users.updateOne({ _id: user.id }, { $set: { passwordHash: hash, updatedAt: new Date() } }, t.o);
      await revokeSessions(t, user.id, res.locals.session.id);
      await emit(t, 'ACCOUNT_SECURITY', [user.id], { note: 'Your password was changed.' });
      await audit(t, { user, ip, requestId }, 'auth.password_changed', 'user', user.id);
    });
  },
});

route('GET /auth/sessions', {
  summary: 'Own active sessions',
  handler: async ({ user, res }) => (await c.sessions.find({ userId: user.id, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ lastSeenAt: -1 }).limit(50).toArray())
    .map((x) => ({ id: x._id, ip: x.ip, userAgent: x.userAgent, createdAt: x.createdAt, lastSeenAt: x.lastSeenAt, current: x._id === res.locals.session.id })),
});
route('DELETE /auth/sessions/:id', {
  summary: 'Revoke one of your own sessions',
  handler: async ({ user, id }) => { await c.sessions.updateOne({ _id: id(), userId: user.id }, { $set: { revokedAt: new Date() } }); },
});

route('POST /auth/mfa/setup', {
  summary: 'Start authenticator setup',
  handler: async ({ user }) => {
    if (user.mfaEnabled) throw conflict('Multi-factor sign-in is already on.');
    const secret = newTotpSecret();
    await c.users.updateOne({ _id: user.id, mfaEnabled: false }, { $set: { mfaSecretEnc: encrypt(secret), mfaLastStep: 0 } });
    const uri = `otpauth://totp/GPMS:${encodeURIComponent(user.username)}?secret=${secret}&issuer=GPMS`;
    return { secret, qr: await QRCode.toDataURL(uri, { margin: 1 }) };
  },
});
route('POST /auth/mfa', {
  summary: 'Turn multi-factor sign-in on or off with a current code',
  body: z.object({ enabled: z.boolean(), code: z.string().trim().min(6).max(10) }),
  handler: async ({ user, body, ip, requestId }) => {
    await sharedLimit('mfa:' + user.id, 10, 300);
    if (!body.enabled && adminMfaRequired() && can(user, ADMINISTRATIVE)) throw forbidden('Administrators must keep multi-factor sign-in on.');
    const u: any = await c.users.findOne({ _id: user.id });
    if (!u.mfaSecretEnc || !(await consumeMfa(u as any, body.code))) throw invalid('That code is not correct. Wait for a new code and try again.');
    await tx(async (t) => {
      await c.users.updateOne({ _id: user.id }, { $set: { mfaEnabled: body.enabled, ...(!body.enabled && { mfaSecretEnc: null }) } }, t.o);
      await emit(t, 'ACCOUNT_SECURITY', [user.id], { note: body.enabled ? 'Multi-factor sign-in was turned on.' : 'Multi-factor sign-in was turned off.' });
      await audit(t, { user, ip, requestId }, 'auth.mfa_changed', 'user', user.id, { enabled: body.enabled });
    });
  },
});
