// How many employee gate passes one person may take in a week, month or year. Each department has its own limits.
import { c, type Tx } from '../database/db.ts';
import { invalid } from '../utils/errors.ts';
import { between } from '../utils/query.ts';

export const PERIODS = ['week', 'month', 'year'] as const;
/** First and last day of the period around a moment, in Sri Lanka time. Weeks start on Monday. */
function bounds(period: (typeof PERIODS)[number], at: Date): [string, string] {
  const d = new Date(at.getTime() + 5.5 * 3600_000), y = d.getUTCFullYear(), m = d.getUTCMonth(), monday = d.getUTCDate() - ((d.getUTCDay() + 6) % 7);
  const [from, to] = period === 'week' ? [Date.UTC(y, m, monday), Date.UTC(y, m, monday + 6)] : period === 'month' ? [Date.UTC(y, m, 1), Date.UTC(y, m + 1, 0)] : [Date.UTC(y, 0, 1), Date.UTC(y, 11, 31)];
  return [new Date(from).toISOString().slice(0, 10), new Date(to).toISOString().slice(0, 10)];
}
/** Requests that were refused, cancelled or never used do not count. */
export async function usage(t: Tx, employeeId: number, departmentId: number, at: Date) {
  const limits = (await c.departments.findOne({ _id: departmentId }, { ...t.o, projection: { passLimits: 1 } }))?.passLimits ?? {}, result = [];
  for (const period of PERIODS) if (limits[period] != null) result.push({ period, limit: limits[period] as number,
    used: await c.gate_passes.countDocuments({ type: 'EMPLOYEE', 'employee.employeeId': employeeId, status: { $nin: ['DRAFT', 'REJECTED', 'CANCELLED', 'EXPIRED'] }, ...between('startsAt', ...bounds(period, at)) }, t.o) });
  return result;
}
export async function checkLimit(t: Tx, employeeId: number, departmentId: number, at: Date) {
  // Two requests of one person at the same moment conflict here, so both cannot take the last place.
  await c.employees.updateOne({ _id: employeeId }, { $set: { limitCheckedAt: new Date() } }, t.o);
  const full = (await usage(t, employeeId, departmentId, at)).find((x) => x.used >= x.limit);
  if (full?.period === 'week') throw invalid('This department allows {limit} gate passes a week for each employee. {used} are already used.', undefined, full);
  if (full?.period === 'month') throw invalid('This department allows {limit} gate passes a month for each employee. {used} are already used.', undefined, full);
  if (full) throw invalid('This department allows {limit} gate passes a year for each employee. {used} are already used.', undefined, full);
}
