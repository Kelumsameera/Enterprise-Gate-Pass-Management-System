import { z } from 'zod';
import { c, nextId, row, tx, type Tx } from '../database/db.ts';
import { ADMINISTRATIVE, pageQuery, route } from '../middleware/route.ts';
import type { User } from '../middleware/session.ts';
import { keepSuperAdmin, newUser } from '../services/access.ts';
import { audit } from '../services/audit.ts';
import { emit } from '../services/events.ts';
import { mailConfigured, sendMail } from '../services/mail.ts';
import { conflict, forbidden, invalid, notFound } from '../utils/errors.ts';
import { tr } from '../utils/language.ts';
import { and, contains, join, list, mustExist } from '../utils/query.ts';
import { passwordLink, revokeSessions } from './auth.ts';

/** Only someone who holds an administrative permission can hand it out or manage an account that has it. */
export async function assertOutranks(t: Tx, me: User, roleIds: number[], extra: string[] = []) {
  const lacking = ADMINISTRATIVE.filter((k) => !me.permissions.includes(k));
  if (lacking.some((k) => extra.includes(k)) || (lacking.length && (await c.roles.findOne({ _id: { $in: roleIds }, permissions: { $in: lacking } }, t.o)))) throw forbidden('This account or role has administrative rights you do not hold.');
}

route('GET /users', {
  summary: 'List user accounts', perm: 'user.manage',
  query: z.object({ ...pageQuery, status: z.enum(['PENDING', 'ACTIVE', 'SUSPENDED']).optional() }),
  handler: async ({ query: q }) => {
    const staff = q.q ? await c.employees.find({ employeeNo: contains(q.q) }, { projection: { _id: 1 } }).limit(500).toArray() : [];
    return list('users', and([q.q && { $or: [{ username: contains(q.q) }, { displayName: contains(q.q) }, { employeeId: { $in: staff.map((e) => e._id) } }] }, q.status && { status: q.status }]), { displayName: 1, _id: 1 }, q, [
      ...join('employees', 'employeeId', 'employeeNo', 'employeeNo'), ...join('employees', 'employeeId', 'departmentId', 'departmentId'), ...join('departments', 'departmentId', 'departmentName'),
      { $lookup: { from: 'roles', localField: 'roleIds', foreignField: '_id', as: 'roles', pipeline: [{ $sort: { _id: 1 } }, { $project: { _id: 0, id: '$_id', name: 1 } }] } },
      { $project: { username: 1, displayName: 1, email: 1, status: 1, mfaEnabled: 1, lastLoginAt: 1, employeeId: 1, employeeNo: 1, departmentName: 1, roles: 1, departmentIds: 1, extraPermissions: { $ifNull: ['$extraPermissions', []] } } }]);
  },
});

export const userBody = z.object({
  username: z.string().trim().regex(/^[A-Za-z0-9._@-]{3,100}$/, 'Use 3 or more letters, numbers, dots, dashes or @'),
  displayName: z.string().trim().min(1).max(120),
  email: z.email().max(200).nullish().or(z.literal('').transform(() => null)),
  employeeId: z.number().int().positive().nullish(),
  roleIds: z.array(z.number().int()).min(1, 'Choose at least one role'),
  departmentIds: z.array(z.number().int()).default([]),
});
async function checked(t: Tx, b: z.infer<typeof userBody>) {
  await mustExist(t, { roles: b.roleIds, departments: b.departmentIds, employees: [b.employeeId] });
  return { username: b.username, nameKey: b.username.toLowerCase(), displayName: b.displayName, email: b.email ?? null, employeeId: b.employeeId ?? null, roleIds: [...new Set(b.roleIds)], departmentIds: [...new Set(b.departmentIds)] };
}
async function deliverLink(email: string | null | undefined, link: string, subject: string) {
  if (!email || !mailConfigured()) return false;
  return sendMail(email, tr(subject), tr('Set your password with this link:') + `\n\n${link}`).then(() => true, () => false);
}

route('POST /users', {
  summary: 'Create an account; returns a one-time activation link', perm: 'user.manage', body: userBody,
  handler: async ({ body: b, ...ctx }) => {
    const { link, id } = await tx(async (t) => {
      await assertOutranks(t, ctx.user, b.roleIds);
      const id = await nextId('users');
      await c.users.insertOne(newUser({ _id: id, ...(await checked(t, b)) }), t.o);
      await audit(t, ctx, 'user.create', 'user', id, b);
      return { id, link: await passwordLink(t, id, 72) };
    });
    return { id, link, emailed: await deliverLink(b.email, link, 'Activate your GPMS account') };
  },
});

async function lockTarget(t: Tx, me: User, id: number) {
  const u = await c.users.findOne({ _id: id }, t.o);
  if (!u) throw notFound('User');
  await assertOutranks(t, me, u.roleIds, u.extraPermissions);
  return u;
}
route('PUT /users/:id', {
  summary: 'Update an account and its roles', perm: 'user.manage', body: userBody,
  handler: async ({ body: b, id, ...ctx }) => tx(async (t) => {
    const before = await lockTarget(t, ctx.user, id());
    const roles: number[] = before.roleIds;
    if (id() === ctx.user.id && (roles.length !== b.roleIds.length || roles.some((r) => !b.roleIds.includes(r)))) throw forbidden('You cannot change your own roles.');
    if (id() === ctx.user.id && (b.employeeId ?? null) !== before.employeeId) throw forbidden('You cannot change your own employee record link.');
    await assertOutranks(t, ctx.user, b.roleIds);
    await c.users.updateOne({ _id: id() }, { $set: { ...(await checked(t, b)), updatedAt: new Date() } }, t.o);
    if (before.status === 'ACTIVE') await keepSuperAdmin(t);
    const { username, displayName, email, employeeId, status } = before;
    await audit(t, ctx, 'user.update', 'user', id(), b, { username, displayName, email, employeeId, status, roleIds: roles });
  }),
});
route('PUT /users/:id/access', {
  summary: "Set one person's roles and the extra permissions only they have", perm: 'user.manage',
  body: z.object({ roleIds: userBody.shape.roleIds, extraPermissions: z.array(z.string()).max(100) }),
  handler: async ({ body: b, id, ...ctx }) => tx(async (t) => {
    if (!ctx.user.permissions.includes('role.manage')) throw forbidden();
    if (id() === ctx.user.id) throw forbidden('You cannot change your own roles.');
    const before = await lockTarget(t, ctx.user, id()), roleIds = [...new Set(b.roleIds)];
    await assertOutranks(t, ctx.user, roleIds);
    await mustExist(t, { roles: roleIds });
    // What a role already gives is not stored again, so it goes away with the role.
    const given = (await c.roles.find({ _id: { $in: roleIds } }, t.o).toArray()).flatMap((r) => r.permissions);
    const extraPermissions = (await permissions(t, ctx.user, b.extraPermissions)).filter((k) => !given.includes(k));
    await c.users.updateOne({ _id: id() }, { $set: { roleIds, extraPermissions, updatedAt: new Date() } }, t.o);
    if (before.status === 'ACTIVE') await keepSuperAdmin(t);
    await audit(t, ctx, 'user.access', 'user', id(), { roleIds, extraPermissions }, { roleIds: before.roleIds, extraPermissions: before.extraPermissions ?? [] });
  }),
});
route('POST /users/:id/status', {
  summary: 'Activate or suspend an account', perm: 'user.manage', body: z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) }),
  handler: async ({ body, id, ...ctx }) => tx(async (t) => {
    if (id() === ctx.user.id) throw forbidden('You cannot change your own status.');
    const before = await lockTarget(t, ctx.user, id());
    // An account that never set a password goes back to PENDING instead of ACTIVE.
    const status = body.status === 'ACTIVE' && !before.passwordHash && !before.googleSub ? 'PENDING' : body.status;
    await c.users.updateOne({ _id: id() }, { $set: { status, failedLogins: 0, lockedUntil: null, updatedAt: new Date() } }, t.o);
    if (body.status === 'SUSPENDED') { await keepSuperAdmin(t); await revokeSessions(t, id()); }
    await audit(t, ctx, 'user.status', 'user', id(), body, { status: before.status });
  }),
});
route('POST /users/:id/reset', {
  summary: 'Create a one-time password link; optionally clear multi-factor sign-in', perm: 'user.manage',
  body: z.object({ clearMfa: z.boolean().default(false) }),
  handler: async ({ body, id, ...ctx }) => {
    const { link, email } = await tx(async (t) => {
      const u = await lockTarget(t, ctx.user, id());
      if (u.status === 'SUSPENDED') throw conflict('Activate the account first.');
      if (body.clearMfa) await c.users.updateOne({ _id: id() }, { $set: { mfaEnabled: false, mfaSecretEnc: null } }, t.o);
      await emit(t, 'ACCOUNT_SECURITY', [id()], { note: 'An administrator created a password reset link for your account.' });
      await audit(t, ctx, 'user.reset_link', 'user', id(), body);
      return { email: u.email, link: await passwordLink(t, id(), 24) };
    });
    return { link, emailed: await deliverLink(email, link, 'Reset your GPMS password') };
  },
});

// --- Roles -----------------------------------------------------------------
route('GET /roles', {
  summary: 'Roles with their permissions', perm: ['role.manage', 'user.manage', 'workflow.manage'],
  handler: async () => (await c.roles.aggregate([{ $sort: { _id: 1 } }, { $lookup: { from: 'users', localField: '_id', foreignField: 'roleIds', as: 'userCount', pipeline: [{ $project: { _id: 1 } }] } }, { $set: { userCount: { $size: '$userCount' } } }]).toArray()).map(row),
});
route('GET /permissions', { summary: 'All permissions', perm: 'role.manage', handler: async () => (await c.permissions.find().sort({ _id: 1 }).toArray()).map((p) => ({ key: p._id, description: p.description })) });

const roleBody = z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(200).default(''), permissions: z.array(z.string()) });
const permissions = async (t: Tx, me: User, keys: string[], before: string[] = []) => {
  if ([...keys, ...before].some((k) => ADMINISTRATIVE.includes(k) && !me.permissions.includes(k))) throw forbidden('This role has administrative rights you do not hold.');
  const known = [...new Set(keys)];
  if ((await c.permissions.countDocuments({ _id: { $in: known as any[] } }, t.o)) !== known.length) throw invalid('A value is not allowed.');
  return known;
};
route('POST /roles', {
  summary: 'Create a custom role', perm: 'role.manage', body: roleBody,
  handler: async ({ body: b, ...ctx }) => tx(async (t) => {
    const key = 'CUSTOM_' + b.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    const id = await nextId('roles');
    await c.roles.insertOne({ _id: id, key, name: b.name, description: b.description, isSystem: false, permissions: await permissions(t, ctx.user, b.permissions) }, t.o);
    await audit(t, ctx, 'role.create', 'role', id, b);
    return { id };
  }),
});
route('PUT /roles/:id', {
  summary: 'Update a role and its permissions', perm: 'role.manage', body: roleBody,
  handler: async ({ body: b, id, ...ctx }) => tx(async (t) => {
    const r = await c.roles.findOne({ _id: id() }, t.o);
    if (!r) throw notFound('Role');
    if (r.key === 'SUPER_ADMIN') throw forbidden('The Super Admin role is fixed so the system cannot be locked out.');
    if (await c.users.findOne({ _id: ctx.user.id, roleIds: id() }, t.o)) throw forbidden('You cannot edit a role you hold yourself.');
    await c.roles.updateOne({ _id: id() }, { $set: { name: b.name, description: b.description, permissions: await permissions(t, ctx.user, b.permissions, r.permissions) } }, t.o);
    await audit(t, ctx, 'role.update', 'role', id(), b, { name: r.name, permissions: r.permissions });
  }),
});
route('DELETE /roles/:id', {
  summary: 'Delete an unused custom role', perm: 'role.manage',
  handler: async ({ id, ...ctx }) => tx(async (t) => {
    if ((await c.users.findOne({ roleIds: id() }, t.o)) || !(await c.roles.deleteOne({ _id: id(), isSystem: false }, t.o)).deletedCount)
      throw conflict('Only custom roles with no users can be deleted.');
    await audit(t, ctx, 'role.delete', 'role', id());
  }),
});
