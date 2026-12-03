// Demonstration data for development and tests only. Refuses any other database, and any database that has users.
import { c, client, database, nextId, tx } from '../src/database/db.ts';
import { config } from '../src/config/config.ts';
import { newUser } from '../src/services/access.ts';
import { hashPassword } from '../src/utils/crypto.ts';

export const DEV_PASSWORD = 'DevPassword#2026';

const departments = [['MGMT', 'Management', 'කළමනාකරණය', null], ['PROD', 'Production', 'නිෂ්පාදන', 'MGMT'], ['WH', 'Warehouse', 'ගබඩාව', 'MGMT'], ['HR', 'Human Resources', 'මානව සම්පත්', 'MGMT'], ['SEC', 'Security', 'ආරක්ෂක', 'MGMT']] as const;
// username, role, employee no, name, department, designation
export const people = [
  ['admin', 'SUPER_ADMIN', null, 'System Administrator', null, null],
  ['hr', 'HR_ADMIN', 'E1001', 'Dev HR Officer', 'HR', 'HR Officer'],
  ['manager', 'MANAGER', 'E1002', 'Dev Production Manager', 'PROD', 'Production Manager'],
  ['executive', 'EXECUTIVE', 'E1003', 'Dev Production Executive', 'PROD', 'Production Executive'],
  ['security', 'SECURITY', 'E1004', 'Dev Security Officer', 'SEC', 'Security Officer'],
  ['employee', 'EMPLOYEE', 'E1005', 'Dev Machine Operator', 'PROD', 'Machine Operator'],
  ['manager2', 'MANAGER', 'E1006', 'Dev Plant Manager', 'MGMT', 'Plant Manager'],
  ['executive2', 'EXECUTIVE', 'E1007', 'Dev Operations Executive', 'MGMT', 'Operations Executive'],
  ['security2', 'SECURITY', 'E1008', 'Dev Relief Officer', 'SEC', 'Security Officer'],
  ['employee2', 'EMPLOYEE', 'E1009', 'Dev Storekeeper', 'WH', 'Storekeeper'],
  ['gm', 'GENERAL_MANAGER', 'E1010', 'Dev General Manager', 'MGMT', 'General Manager'],
] as const;
const approvers: Record<string, [executive: string, manager: string]> = { MGMT: ['E1007', 'E1006'], PROD: ['E1003', 'E1002'] };
const gates = [['MAIN', 'Main Gate', 'ප්‍රධාන ගේට්ටුව', 'BOTH', 'security'], ['STORES', 'Stores Gate', 'ගබඩා ගේට්ටුව', 'BOTH', 'security2'], ['EXIT', 'Staff Exit', 'කාර්ය මණ්ඩල පිටවීම', 'OUT', 'security']] as const;
const terms = `HR Officer = මානව සම්පත් නිලධාරී
Production Manager = නිෂ්පාදන කළමනාකරු
Production Executive = නිෂ්පාදන විධායක නිලධාරී
Security Officer = ආරක්ෂක නිලධාරී
Machine Operator = යන්ත්‍ර ක්‍රියාකරු
Plant Manager = කර්මාන්තශාලා කළමනාකරු
Operations Executive = මෙහෙයුම් විධායක නිලධාරී
Storekeeper = ගබඩා භාරකරු`;

export async function seedDev() {
  if (config.NODE_ENV === 'production' || !/^GatePassesManagementSystem_(dev|test)$/.test(database.databaseName)) throw new Error('Demonstration data is only allowed in the development and test databases.');
  const passwordHash = await hashPassword(DEV_PASSWORD), now = new Date(), ids = async <T extends string>(name: string, keys: readonly (T | null)[]) => {
    const m = new Map<string, number>();
    for (const k of keys) if (k) m.set(k, await nextId(name));
    return m;
  };
  if (await c.users.findOne()) throw new Error('The database already has users. Nothing was changed.');
  const roles = new Map((await c.roles.find().toArray()).map((r) => [r.key, r._id]));
  if (!roles.size) throw new Error('Run "npm run migrate" first.');
  const d = await ids('departments', departments.map((x) => x[0])), e = await ids('employees', people.map((x) => x[2])), u = await ids('users', people.map((x) => x[0])), g = await ids('gates', gates.map((x) => x[0]));
  const stamps = { createdAt: now, updatedAt: now };
  await tx(async (t) => {
    if (await c.users.findOne({}, t.o)) throw new Error('The database already has users. Nothing was changed.');
    for (const [code, name, nameSi, parent] of departments) await t.add('departments', { _id: d.get(code), code, name, nameSi, parentId: parent && d.get(parent), isActive: true,
      supervisors: { EXECUTIVE: e.get(approvers[code]?.[0]) ?? null, MANAGER: e.get(approvers[code]?.[1]) ?? null }, ...stamps });
    for (const [username, role, no, displayName, dept, designation] of people) {
      if (no) await t.add('employees', { _id: e.get(no), employeeNo: no, noKey: no, fullName: displayName, departmentId: d.get(dept), designation, email: null, phone: null, status: 'ACTIVE', joinedOn: null, supervisors: { EXECUTIVE: null, MANAGER: null }, ...stamps });
      await t.add('users', newUser({ _id: u.get(username)!, username, displayName, employeeId: no ? e.get(no) : null, passwordHash, status: 'ACTIVE', roleIds: [roles.get(role)!] }));
    }
    for (const [code, name, nameSi, direction, officer] of gates) await t.add('gates', { _id: g.get(code), code, name, nameSi, location: '', direction, opensAt: null, closesAt: null, isActive: true, officerIds: [u.get(officer)], ...stamps });
    await c.system_settings.updateOne({ _id: 'guardroom.procedure' as any }, { $set: { value: 'Development example, not a company procedure' } }, { ...t.o, upsert: true });
    await c.system_settings.updateOne({ _id: 'language.terms' as any }, { $set: { value: terms } }, { ...t.o, upsert: true });
  });
}
if (import.meta.main) {
  await seedDev().then(() => console.log(`${database.databaseName}: accounts ${people.map((p) => p[0]).join(', ')}\nPassword for all: ${DEV_PASSWORD}`), (e) => { console.error(e.message); process.exitCode = 1; });
  await client.close();
}
