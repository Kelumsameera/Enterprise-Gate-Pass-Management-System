// People ask for an account themselves. Nothing works until HR or an administrator approves.
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { c, nextId, tx, type Tx } from '../database/db.ts';
import { can, pageQuery, route } from '../middleware/route.ts';
import { sharedLimit } from '../middleware/rate-limit.ts';
import { newUser, usersWith } from '../services/access.ts';
import { audit } from '../services/audit.ts';
import { emit } from '../services/events.ts';
import { forget, recall } from '../services/google.ts';
import { mailConfigured, sendMail } from '../services/mail.ts';
import { getSettings } from '../services/settings.ts';
import { hashPassword } from '../utils/crypto.ts';
import { AppError, conflict, forbidden, invalid } from '../utils/errors.ts';
import { lang, tr } from '../utils/language.ts';
import { join, list, mustExist } from '../utils/query.ts';
import { password } from './auth.ts';
import { chosenWorkflow } from '../workflows/approvals.ts';
import { assertOutranks, userBody } from './users.ts';

route('GET /auth/register', {
  summary: 'The Google account waiting to be registered in this browser', public: true,
  handler: ({ req }) => { const g = recall(req, 'register'); return { google: g && { name: g.name, email: g.email } }; },
});
route('POST /auth/register', {
  summary: 'Ask for an account. HR or an administrator decides', public: true,
  body: z.object({ employeeNo: z.string().trim().regex(/^[A-Za-z0-9._@/-]{1,30}$/, 'Check this value'), fullName: z.string().trim().min(2, 'Required').max(120),
    phone: z.string().trim().min(7, 'Required').max(40).regex(/^[\d +()-]*$/, 'Use numbers, spaces and +'), password: password.nullish(),
    email: z.email('Check this email address').max(200).nullish().or(z.literal('').transform(() => null)), google: z.boolean().default(false) }),
  handler: async ({ body: b, req, res, ip, requestId }) => {
    if (!getSettings()['auth.registration']) throw forbidden('Registration is closed. Ask HR for an account.');
    // Many people may register from the factory's one address, but nobody needs the same number often.
    await sharedLimit('register:' + ip, 60, 3600);
    await sharedLimit('register-no:' + b.employeeNo.toUpperCase(), 3, 86_400);
    const google = b.google ? recall(req, 'register') : null;
    if (b.google && !google) throw invalid('The Google sign-in took too long. Start again.');
    if (!google && !b.password) throw new AppError(422, 'VALIDATION', 'Some fields need attention.', [{ field: 'password', message: 'Required' }]);
    const passwordHash = google ? null : await hashPassword(b.password!), reference = String(randomInt(100_000, 1_000_000)), id = await nextId('account_requests');
    await tx(async (t) => {
      // The answer is the same whether or not the employee exists, so numbers cannot be tried out here.
      await t.add('account_requests', { _id: id, reference, employeeNo: b.employeeNo, noKey: b.employeeNo.toUpperCase(), fullName: b.fullName, phone: b.phone, email: google?.email ?? b.email?.toLowerCase() ?? null, googleSub: google?.sub ?? null,
        passwordHash, language: lang(), status: 'PENDING', createdAt: new Date(), decidedAt: null, decidedBy: null, reason: null });
      await emit(t, 'ACCOUNT_REQUEST', (await usersWith(t, 'registration.approve')).map((u) => u._id), { person: b.fullName, employeeNo: b.employeeNo, link: '/registrations' });
      await audit(t, { ip, requestId }, 'registration.create', 'account_request', id, { employeeNo: b.employeeNo, google: !!google });
    });
    forget(res, 'register');
    return { reference };
  },
});

route('GET /registrations', {
  summary: 'People who asked for an account', perm: 'registration.approve',
  query: z.object({ ...pageQuery, status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING') }),
  handler: ({ query: q }) => list('account_requests', { status: q.status }, { _id: q.status === 'PENDING' ? 1 : -1 }, q, [
    { $lookup: { from: 'employees', localField: 'noKey', foreignField: 'noKey', as: 'e', pipeline: [{ $match: { status: 'ACTIVE' } }] } },
    { $set: { employeeId: { $ifNull: [{ $first: '$e._id' }, null] }, recordName: { $ifNull: [{ $first: '$e.fullName' }, null] }, departmentId: { $first: '$e.departmentId' }, google: { $ne: ['$googleSub', null] } } },
    ...join('departments', 'departmentId', 'departmentName'), ...join('users', 'decidedBy', 'decidedByName', 'displayName'),
    { $lookup: { from: 'users', localField: 'employeeId', foreignField: 'employeeId', as: 'account', pipeline: [{ $match: { employeeId: { $ne: null } } }, { $project: { _id: 1 } }] } }, { $set: { hasAccount: { $gt: [{ $size: '$account' }, 0] } } },
    { $project: { reference: 1, employeeNo: 1, fullName: 1, phone: 1, email: 1, google: 1, status: 1, createdAt: 1, decidedAt: 1, decidedByName: 1, reason: 1, employeeId: 1, recordName: 1, departmentName: 1, hasAccount: 1 } }]),
});

/** Closes a waiting request and returns it as it was. The password does not stay behind. */
async function decide(t: Tx, id: number, set: object) {
  const r: any = await c.account_requests.findOneAndUpdate({ _id: id, status: 'PENDING' }, { $set: { ...set, decidedAt: new Date(), passwordHash: null } }, t.o);
  if (!r) throw conflict('This request was already decided.');
  return r;
}
/** The address Google confirmed, or the one the person gave (optional). Without one, nobody is emailed. */
const tell = (r: any, text: string) => { if (r.email && mailConfigured()) sendMail(r.email, tr('Your GPMS account request', {}, r.language), text).catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'registration email failed', error: e.message }))); };

route('POST /registrations/:id/approve', {
  summary: 'Create the account. Only people who manage accounts can give a role other than Employee', perm: 'registration.approve',
  body: z.object({ employeeId: z.number().int().positive('Choose the employee record'), username: userBody.shape.username, workflowId: z.number().int().positive().nullish(), roleIds: z.array(z.number().int()).max(20).default([]) }),
  handler: async ({ body: b, id, ...ctx }) => {
    const r = await tx(async (t) => {
      const before = await decide(t, id(), { status: 'APPROVED', decidedBy: ctx.user.id });
      const e = await c.employees.findOne({ _id: b.employeeId, status: 'ACTIVE' }, t.o);
      if (!e) throw invalid('Choose an active employee.');
      if (e._id === ctx.user.employeeId || (await c.users.findOne({ employeeId: e._id }, t.o))) throw conflict('This employee already has an account.');
      if (await c.users.findOne({ nameKey: b.username.toLowerCase() }, t.o)) throw conflict('This username is taken. Choose another.');
      if (before.googleSub && (await c.users.findOne({ googleSub: before.googleSub }, t.o))) throw conflict('This Google account is connected to another user.');
      const basic = (await c.roles.findOne({ key: 'EMPLOYEE' }, t.o))!._id, roleIds = b.roleIds.length ? [...new Set(b.roleIds)] : [basic];
      if (roleIds.some((x) => x !== basic)) {
        if (!can(ctx.user, 'user.manage')) throw forbidden('Only an administrator can give another role.');
        await assertOutranks(t, ctx.user, roleIds);
        await mustExist(t, { roles: roleIds });
      }
      const userId = await nextId('users');
      await c.users.insertOne(newUser({ _id: userId, username: b.username, displayName: e.fullName, employeeId: e._id, roleIds, email: before.email, language: before.language, passwordHash: before.passwordHash, status: 'ACTIVE',
        ...(before.googleSub && { googleSub: before.googleSub }) }), t.o);
      // The employee record gets what the person gave, but only where it is still empty: HR's own entries stay.
      const given = Object.fromEntries((['phone', 'email'] as const).filter((k) => before[k] && !e[k]).map((k) => [k, before[k]]));
      if (b.workflowId && !can(ctx.user, 'employee.manage')) throw forbidden();
      const record = { ...given, ...(b.workflowId && { workflowId: await chosenWorkflow(t, b.workflowId) }) };
      if (Object.keys(record).length) await c.employees.updateOne({ _id: e._id }, { $set: { ...record, updatedAt: new Date() } }, t.o);
      await audit(t, ctx, 'registration.approve', 'user', userId, { requestId: id(), username: b.username, employeeId: e._id, roleIds, workflowId: b.workflowId ?? null, filled: Object.keys(given) });
      return before;
    });
    tell(r, tr('Your account is ready. Username: {username}', { username: b.username }, r.language));
  },
});
route('POST /registrations/:id/reject', {
  summary: 'Refuse an account request', perm: 'registration.approve', body: z.object({ reason: z.string().trim().min(1).max(300) }),
  handler: async ({ body, id, ...ctx }) => {
    const r = await tx(async (t) => {
      const before = await decide(t, id(), { status: 'REJECTED', decidedBy: ctx.user.id, reason: body.reason });
      await audit(t, ctx, 'registration.reject', 'account_request', id(), body);
      return before;
    });
    tell(r, tr('Your account request was not approved. Reason: {reason}', { reason: body.reason }, r.language));
  },
});
