// Employees, departments and gates.
import { z } from 'zod';
import { c, db, nextId, row, tx, type Tx } from '../database/db.ts';
import { can, pageQuery, route } from '../middleware/route.ts';
import { idName, keepSuperAdmin, usersWith } from '../services/access.ts';
import { PERIODS, usage } from '../services/limits.ts';
import { audit } from '../services/audit.ts';
import { readTable } from '../services/spreadsheet.ts';
import { syncEmployees } from '../integrations/employee-directory.ts';
import { revokeSessions } from './auth.ts';
import { assertOutranks } from './users.ts';
import { chosenWorkflow } from '../workflows/approvals.ts';
import { forbidden, invalid, notFound } from '../utils/errors.ts';
import { and, contains, join, list, mustExist } from '../utils/query.ts';

const id = z.number().int().positive();
const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const supervisors = z.object({ EXECUTIVE: id.nullish(), MANAGER: id.nullish() }).default({});
const nameSi = optionalText(100);
/** Replaces supervisor ids with { id, name }. */
const withSupervisors = [{ $set: { people: ['$supervisors.EXECUTIVE', '$supervisors.MANAGER'] } }, { $lookup: { from: 'employees', as: 'people', localField: 'people', foreignField: '_id', pipeline: [{ $project: { _id: 0, id: '$_id', name: '$fullName' } }] } }];
const named = ({ people, ...d }: any) => ({ ...d, supervisors: Object.fromEntries(Object.entries(d.supervisors).flatMap(([level, sup]) => people.filter((x: any) => x.id === sup).map((x: any) => [level, x]))) });

// --- Employees -------------------------------------------------------------
route('GET /employees', {
  summary: 'Search employees', perm: ['employee.view', 'employee.manage'],
  query: z.object({ ...pageQuery, departmentId: z.coerce.number().int().optional(), status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
    sort: z.enum(['name', 'number', 'newest']).default('name') }),
  handler: async ({ query: q }) => {
    const page = await list('employees', and([q.q && { $or: [{ fullName: contains(q.q) }, { employeeNo: contains(q.q) }] }, q.departmentId && { departmentId: q.departmentId }, q.status && { status: q.status }]),
      q.sort === 'name' ? { fullName: 1, _id: 1 } : q.sort === 'number' ? { noKey: 1 } : { createdAt: -1, _id: -1 }, q, [...join('departments', 'departmentId', 'departmentName'), ...withSupervisors,
        { $lookup: { from: 'attachments', localField: '_id', foreignField: 'employeeId', as: 'photo', pipeline: [{ $project: { _id: 1 } }] } }, { $set: { photoId: { $ifNull: [{ $first: '$photo._id' }, null] } } }, { $unset: ['photo', 'noKey', 'createdAt', 'updatedAt', 'limitCheckedAt'] }]);
    page.rows = page.rows.map(named);
    return page;
  },
});

// Minimal directory for pickers (host, responsible employee). No contact details.
route('GET /employees/lookup', {
  summary: 'Find active employees by name or number',
  query: z.object({ q: z.string().trim().max(100).default(''), id: z.coerce.number().int().optional() }),
  handler: async ({ query: q }) => (await c.employees.aggregate([{ $match: q.id ? { _id: q.id } : { status: 'ACTIVE', $or: [{ fullName: contains(q.q) }, { employeeNo: contains(q.q) }] } }, { $sort: { fullName: 1 } }, { $limit: 15 },
    ...join('departments', 'departmentId', 'departmentName'), { $project: { employeeNo: 1, fullName: 1, departmentName: 1 } }]).toArray()).map(row),
});

const employeeBody = z.object({
  employeeNo: z.string().trim().regex(/^[A-Za-z0-9/_-]{1,30}$/, 'Use letters, numbers, dashes or slashes'),
  fullName: z.string().trim().min(1).max(150),
  departmentId: id,
  designation: z.string().trim().max(100).default(''),
  email: optionalText(200), phone: optionalText(40),
  joinedOn: z.iso.date().nullish().or(z.literal('').transform(() => null)),
  supervisors,
  workflowId: id.nullish(),
});
async function approvers(t: Tx, s: z.infer<typeof supervisors>, employeeId?: number) {
  if (employeeId && (s.EXECUTIVE === employeeId || s.MANAGER === employeeId)) throw invalid('An employee cannot be their own approver.');
  await mustExist(t, { employees: [s.EXECUTIVE, s.MANAGER] });
  return { EXECUTIVE: s.EXECUTIVE ?? null, MANAGER: s.MANAGER ?? null };
}
async function employeeData(t: Tx, b: z.infer<typeof employeeBody>, employeeId?: number) {
  await mustExist(t, { departments: [b.departmentId] });
  return { ...b, noKey: b.employeeNo.toUpperCase(), joinedOn: b.joinedOn ?? null, supervisors: await approvers(t, b.supervisors, employeeId), workflowId: await chosenWorkflow(t, b.workflowId), updatedAt: new Date() };
}
route('POST /employees', {
  summary: 'Create an employee', perm: 'employee.manage', body: employeeBody,
  handler: async ({ body: b, ...ctx }) => tx(async (t) => {
    const id = await nextId('employees', 20);
    await c.employees.insertOne({ _id: id, status: 'ACTIVE', createdAt: new Date(), ...(await employeeData(t, b)) }, t.o);
    await audit(t, ctx, 'employee.create', 'employee', id, b);
    return { id };
  }),
});
route('PUT /employees/:id', {
  summary: 'Update an employee', perm: 'employee.manage', body: employeeBody,
  handler: async ({ body: b, id, ...ctx }) => tx(async (t) => {
    const before = await c.employees.findOneAndUpdate({ _id: id() }, { $set: await employeeData(t, b, id()) }, t.o);
    if (!before) throw notFound('Employee');
    await audit(t, ctx, 'employee.update', 'employee', id(), b, before);
  }),
});
route('POST /employees/:id/status', {
  summary: 'Activate or deactivate an employee. Deactivating also suspends their login.', perm: 'employee.manage',
  body: z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }),
  handler: async ({ body, id, ...ctx }) => tx(async (t) => {
    if (id() === ctx.user.employeeId) throw forbidden('You cannot change your own employment status.');
    if (!(await c.employees.updateOne({ _id: id() }, { $set: { status: body.status, updatedAt: new Date() } }, t.o)).matchedCount) throw notFound('Employee');
    const u = body.status === 'INACTIVE' && (await c.users.findOne({ employeeId: id() }, t.o));
    if (u) {
      await assertOutranks(t, ctx.user, u.roleIds, u.extraPermissions);
      await c.users.updateOne({ _id: u._id }, { $set: { status: 'SUSPENDED' } }, t.o);
      await keepSuperAdmin(t);
      await revokeSessions(t, u._id);
    }
    await audit(t, ctx, 'employee.status', 'employee', id(), body);
  }),
});
route('POST /employees/import', {
  summary: 'Import employees from CSV or XLSX (all rows or none)', perm: 'employee.manage', upload: 5_000_000,
  query: z.object({ update: z.enum(['true', 'false']).default('false') }),
  handler: async ({ body, query, ...ctx }) => tx(async (t) => {
    const result = await syncEmployees(t, readTable(body), query.update === 'true');
    await audit(t, ctx, 'employee.import', 'employee', null, result);
    return result;
  }),
});

// --- Departments -----------------------------------------------------------
route('GET /departments', {
  summary: 'All departments',
  handler: async ({ user }) => {
    if (!can(user, ['department.manage', 'employee.view'])) return (await c.departments.find({}, { projection: { code: 1, name: 1, nameSi: 1, isActive: 1 } }).sort({ name: 1 }).toArray()).map(row);
    const count = (name: 'employees' | 'gate_passes', match: object) => c[name].aggregate([{ $match: match }, { $group: { _id: '$departmentId', n: { $sum: 1 } } }]).toArray().then((r) => new Map(r.map((x) => [x._id, x.n])));
    const [departments, employees, passes] = await Promise.all([
      c.departments.aggregate([{ $sort: { name: 1 } }, ...join('departments', 'parentId', 'parentName'), ...withSupervisors]).toArray(),
      count('employees', { status: 'ACTIVE' }), count('gate_passes', { createdAt: { $gt: new Date(Date.now() - 30 * 86_400_000) }, status: { $ne: 'DRAFT' } })]);
    return departments.map((d) => ({ ...named(row(d)), employeeCount: employees.get(d._id) ?? 0, passes30d: passes.get(d._id) ?? 0 }));
  },
});
const departmentBody = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,20}$/, 'Use letters, numbers and dashes'),
  name: z.string().trim().min(1).max(100), nameSi, parentId: id.nullish(), isActive: z.boolean().default(true), supervisors,
});
route('POST /departments', {
  summary: 'Create a department', perm: 'department.manage', body: departmentBody,
  handler: async ({ body: b, ...ctx }) => tx(async (t) => {
    const id = await nextId('departments');
    await c.departments.insertOne({ _id: id, createdAt: new Date(), ...(await departmentData(t, b)) }, t.o);
    await audit(t, ctx, 'department.create', 'department', id, b);
    return { id };
  }),
});
async function departmentData(t: Tx, b: z.infer<typeof departmentBody>) {
  await mustExist(t, { departments: [b.parentId] });
  return { ...b, parentId: b.parentId ?? null, supervisors: await approvers(t, b.supervisors), updatedAt: new Date() };
}
route('PUT /departments/:id', {
  summary: 'Update a department and its approvers', perm: 'department.manage', body: departmentBody,
  handler: async ({ body: b, id, ...ctx }) => tx(async (t) => {
    const parents = new Map((await c.departments.find({}, { ...t.o, projection: { parentId: 1 } }).toArray()).map((d) => [d._id, d.parentId]));
    for (let up = b.parentId, n = 0; up && n <= parents.size; up = parents.get(up), n++) if (up === id()) throw invalid('A department cannot report to itself or to one of its own sub-departments.');
    const before = await c.departments.findOneAndUpdate({ _id: id() }, { $set: await departmentData(t, b) }, t.o);
    if (!before) throw notFound('Department');
    await audit(t, ctx, 'department.update', 'department', id(), b, before);
  }),
});

// --- Gate pass limits ---------------------------------------------------------
route('GET /limits', {
  summary: 'Gate pass limits of the departments I look after', perm: 'limit.manage',
  handler: async ({ user }) => (await c.departments.find({ isActive: true, ...(!can(user, 'pass.view.all') && { _id: { $in: user.departmentIds } }) }, { projection: { name: 1, nameSi: 1, passLimits: 1 } }).sort({ name: 1 }).toArray())
    .map(({ passLimits, ...d }) => ({ ...row(d), ...Object.fromEntries(PERIODS.map((p) => [p, passLimits?.[p] ?? null])) })),
});
const limit = z.number().int().min(0).max(999).nullable();
route('PUT /limits/:id', {
  summary: 'Set how many employee passes one person of this department may take', perm: 'limit.manage', body: z.object({ week: limit, month: limit, year: limit }),
  handler: async ({ body: b, id, ...ctx }) => tx(async (t) => {
    if (!can(ctx.user, 'pass.view.all') && !ctx.user.departmentIds.includes(id())) throw notFound('Department');
    const before = await c.departments.findOneAndUpdate({ _id: id() }, { $set: { passLimits: b, updatedAt: new Date() } }, t.o);
    if (!before) throw notFound('Department');
    await audit(t, ctx, 'department.limits', 'department', id(), b, before.passLimits ?? null);
  }),
});
route('GET /limits/usage', {
  summary: 'How much of the limit an employee has used around a date', query: z.object({ employeeId: z.coerce.number().int(), at: z.coerce.date() }),
  handler: async ({ user, query: q }) => {
    if (q.employeeId !== user.employeeId && !can(user, 'pass.create.on_behalf')) throw forbidden();
    const e = await c.employees.findOne({ _id: q.employeeId }, { projection: { departmentId: 1 } });
    return e ? usage(db, e._id, e.departmentId, q.at) : [];
  },
});

// --- Gates -----------------------------------------------------------------
route('GET /gates', {
  summary: 'All gates; officers only with gate.manage',
  handler: async ({ user }) => (await c.gates.aggregate([{ $sort: { name: 1 } }, ...(can(user, 'gate.manage')
    ? [{ $lookup: { from: 'users', localField: 'officerIds', foreignField: '_id', as: 'officers', pipeline: [{ $sort: { displayName: 1 } }, { $project: { _id: 0, id: '$_id', name: '$displayName' } }] } }] : []), { $unset: ['officerIds', 'createdAt', 'updatedAt'] }]).toArray()).map(row),
});
route('GET /gates/officers', {
  summary: 'Users who may be assigned to gates', perm: 'gate.manage',
  handler: async () => (await usersWith(db, 'gate.record', { status: { $ne: 'SUSPENDED' } })).map(idName),
});
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullish().or(z.literal('').transform(() => null));
const gateBody = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,20}$/, 'Use letters, numbers and dashes'),
  name: z.string().trim().min(1).max(100), nameSi, location: z.string().trim().max(200).default(''),
  direction: z.enum(['IN', 'OUT', 'BOTH']), opensAt: time, closesAt: time, isActive: z.boolean().default(true),
  officerIds: z.array(id).default([]),
}).refine((g) => !g.opensAt === !g.closesAt, { path: ['closesAt'], message: 'Set both opening and closing time, or neither' });
async function gateData(t: Tx, b: z.infer<typeof gateBody>) {
  await mustExist(t, { users: b.officerIds });
  return { ...b, opensAt: b.opensAt ?? null, closesAt: b.closesAt ?? null, officerIds: [...new Set(b.officerIds)], updatedAt: new Date() };
}
route('POST /gates', {
  summary: 'Create a gate', perm: 'gate.manage', body: gateBody,
  handler: async ({ body: b, ...ctx }) => tx(async (t) => {
    const id = await nextId('gates');
    await c.gates.insertOne({ _id: id, createdAt: new Date(), ...(await gateData(t, b)) }, t.o);
    await audit(t, ctx, 'gate.create', 'gate', id, b);
    return { id };
  }),
});
route('PUT /gates/:id', {
  summary: 'Update a gate and its officers', perm: 'gate.manage', body: gateBody,
  handler: async ({ body: b, id, ...ctx }) => tx(async (t) => {
    const before = await c.gates.findOneAndUpdate({ _id: id() }, { $set: await gateData(t, b) }, t.o);
    if (!before) throw notFound('Gate');
    await audit(t, ctx, 'gate.update', 'gate', id(), b, before);
  }),
});
