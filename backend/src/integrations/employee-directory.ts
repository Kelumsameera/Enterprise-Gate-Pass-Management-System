// Boundary for employee master data. File import uses it today; a future HR connector
// only needs to produce the same rows and call syncEmployees inside a transaction.
import { z } from 'zod';
import { c, nextId, type Tx } from '../database/db.ts';
import { invalid } from '../utils/errors.ts';
import { tr } from '../utils/language.ts';

const row = z.object({
  employee_no: z.string().trim().regex(/^[A-Za-z0-9/_-]{1,30}$/, 'invalid employee number'),
  full_name: z.string().trim().min(1, 'missing name').max(150),
  department_code: z.string().trim().toUpperCase().min(1, 'missing department code'),
  designation: z.string().trim().max(100).default(''),
  email: z.string().trim().max(200).default(''),
  phone: z.string().trim().max(40).default(''),
});
export const EMPLOYEE_COLUMNS = Object.keys(row.shape);

/** Creates (and optionally updates) employees. Any invalid row rejects the whole batch with row numbers. */
export async function syncEmployees(t: Tx, rows: Record<string, string>[], update: boolean) {
  if (!rows.length) throw invalid('The file has no data rows.');
  if (rows.length > 10_000) throw invalid('Import at most 10,000 rows at a time.');
  const departments = new Map<string, number>((await c.departments.find({}, { ...t.o, projection: { code: 1 } }).toArray()).map((d) => [d.code, d._id]));
  const keys = rows.map((r) => String(r.employee_no ?? '').trim().toUpperCase());
  const existing = new Set((await c.employees.find({ noKey: { $in: keys } }, { ...t.o, projection: { noKey: 1 } }).toArray()).map((e) => e.noKey));
  const seen = new Set<string>();
  const errors: { field: string; message: string }[] = [];
  const good: (z.infer<typeof row> & { departmentId: number })[] = [];
  rows.forEach((r, i) => {
    const fail = (message: string) => errors.push({ field: tr('Row {n}', { n: i + 2 }), message });
    const p = row.safeParse(r);
    if (!p.success) return fail(p.error.issues.map((x) => `${x.path.join('.')}: ${tr(x.message)}`).join('; '));
    const no = p.data.employee_no.toUpperCase(), departmentId = departments.get(p.data.department_code);
    if (!departmentId) return fail(tr('unknown department code {code}', { code: p.data.department_code }));
    if (seen.has(no)) return fail(tr('duplicate employee number {no} in this file', { no }));
    if (existing.has(no) && !update) return fail(tr('employee number {no} already exists', { no }));
    seen.add(no);
    good.push({ ...p.data, departmentId });
  });
  if (errors.length) throw invalid('{count} row(s) have problems. Nothing was imported.', errors.slice(0, 50), { count: errors.length });
  const now = new Date(), ops = [];
  for (const e of good) {
    const noKey = e.employee_no.toUpperCase(), data = { fullName: e.full_name, departmentId: e.departmentId, designation: e.designation, email: e.email || null, phone: e.phone || null, updatedAt: now };
    ops.push(existing.has(noKey) ? { updateOne: { filter: { noKey }, update: { $set: data } } }
      : { insertOne: { document: { _id: await nextId('employees', 500), employeeNo: e.employee_no, noKey, ...data, status: 'ACTIVE', joinedOn: null, supervisors: { EXECUTIVE: null, MANAGER: null }, createdAt: now } } });
  }
  await c.employees.bulkWrite(ops, t.o);
  const updated = good.filter((e) => existing.has(e.employee_no.toUpperCase())).length;
  return { created: good.length - updated, updated };
}
