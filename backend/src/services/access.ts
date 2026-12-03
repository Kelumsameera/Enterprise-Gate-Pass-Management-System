import { c, type Tx } from '../database/db.ts';
import { conflict } from '../utils/errors.ts';

/** Active users holding a permission, through a role or given to them personally. */
export async function usersWith(t: Tx, permission: string, filter: object = { status: 'ACTIVE' }) {
  const roles = await c.roles.find({ permissions: permission }, { ...t.o, projection: { _id: 1 } }).toArray();
  return c.users.find({ $or: [{ roleIds: { $in: roles.map((r) => r._id) } }, { extraPermissions: permission }], ...filter }, { ...t.o, projection: { displayName: 1, employeeId: 1, roleIds: 1 } }).sort({ displayName: 1 }).toArray();
}
/** Call after a change that could take the role away from someone. Two such changes at once conflict. */
export async function keepSuperAdmin(t: Tx) {
  const role = await c.roles.findOneAndUpdate({ key: 'SUPER_ADMIN' }, { $set: { checkedAt: new Date() } }, t.o);
  if (role && !(await c.users.findOne({ roleIds: role._id, status: 'ACTIVE' }, t.o))) throw conflict('At least one active Super Admin must remain.', 'LAST_SUPER_ADMIN');
}
export const idName = (u: any) => ({ id: u._id, displayName: u.displayName });

/** A new account without a password. */
export const newUser = (u: { _id: number; username: string; displayName: string; roleIds: number[]; [other: string]: unknown }) => ({
  email: null, employeeId: null, departmentIds: [], extraPermissions: [], language: null, emailPreferences: {}, passwordHash: null, status: 'PENDING', failedLogins: 0, lockedUntil: null,
  mfaEnabled: false, mfaSecretEnc: null, mfaLastStep: 0, lastLoginAt: null, createdAt: new Date(), updatedAt: new Date(), ...u, nameKey: u.username.toLowerCase(),
});
