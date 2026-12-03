// Small helpers for MongoDB queries.
import { c, row, type Name } from '../database/db.ts';
import type { Tx } from '../database/db.ts';
import { Page } from '../middleware/page.ts';
import { AppError } from './errors.ts';
import { lang, localName } from './language.ts';

/** Case-insensitive "contains". User text is escaped, so it is never a pattern. */
export const contains = (s: string) => ({ $regex: s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' });
export const and = (parts: (object | false | null | undefined | '' | 0)[]): any => {
  const used = parts.filter((p): p is object => !!p);
  return used.length ? { $and: used } : {};
};
/** Start of a Sri Lankan day. */
export const day = (d: string, plusDays = 0) => new Date(new Date(`${d}T00:00:00+05:30`).getTime() + plusDays * 86_400_000);
/** The current time in Sri Lanka as if it were UTC, for reading its date and clock. */
const colombo = () => new Date(Date.now() + 5.5 * 3600_000).toISOString();
export const today = () => colombo().slice(0, 10);
export const clock = () => colombo().slice(11, 16);
export const between = (field: string, from?: string, to?: string) => (from || to) && { [field]: { ...(from && { $gte: day(from) }), ...(to && { $lt: day(to, 1) }) } };

/** Adds one value from another collection. Names of departments, gates and reasons follow the reader's language. */
export function join(from: Name, localField: string, as: string, field = 'name') {
  const translated = ['departments', 'gates', 'pass_reasons'].includes(from) && field === 'name';
  return [{ $lookup: { from, localField, foreignField: '_id', as: '_j', pipeline: [{ $project: { _id: 0, v: translated ? localName() : `$${field}` } }] } },
    { $set: { [as]: { $ifNull: [{ $first: '$_j.v' }, null] } } }, { $unset: '_j' }];
}
export type Join = [from: Name, localField: string, as: string, field?: string];
/** The same for long lists: every other collection is read once instead of once per row. */
export async function joinAll(rows: any[], joins: Join[]) {
  await Promise.all(joins.map(async ([from, local, as, field = 'name']) => {
    const ids = [...new Set(rows.map((r) => r[local]).filter((v) => v != null))], si = `${field}Si`;
    const found = new Map((await c[from].find({ _id: { $in: ids } }, { projection: { [field]: 1, [si]: 1 } }).toArray()).map((d) => [d._id, (lang() === 'si' && d[si]) || d[field]]));
    for (const r of rows) r[as] = found.get(r[local]) ?? null;
  }));
}
/** Counting stops here: an exact total of a long list costs far more than the page itself. */
export const MOST = 10_000;
export async function list(name: Name, match: object, sort: Record<string, 1 | -1>, q: { page: number; pageSize: number }, stages: object[] = []) {
  const [rows, total] = await Promise.all([
    c[name].aggregate([{ $match: match }, { $sort: sort }, { $skip: (q.page - 1) * q.pageSize }, { $limit: q.pageSize }, ...stages], { allowDiskUse: true }).toArray(),
    Object.keys(match).length ? c[name].countDocuments(match, { limit: MOST }) : c[name].estimatedDocumentCount().then((n) => Math.min(n, MOST)),
  ]);
  return new Page(rows.map(row), { page: q.page, pageSize: q.pageSize, total });
}

/** MongoDB has no foreign keys: every referenced id must exist when it is written. */
export async function mustExist(t: Tx, refs: Partial<Record<Name, (number | null | undefined)[]>>) {
  for (const [name, ids] of Object.entries(refs)) {
    const wanted = [...new Set(ids!.filter((i) => i != null))];
    if (wanted.length && (await c[name as Name].countDocuments({ _id: { $in: wanted } }, t.o)) !== wanted.length)
      throw new AppError(422, 'INVALID', 'A selected record does not exist or is still in use.');
  }
}
