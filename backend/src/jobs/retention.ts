// Removes records that approved retention policies allow. Reports only, unless --apply is given.
// Run as the database owner: the application's own account cannot delete history.
//   node backend/src/jobs/retention.ts [--apply]
import { join, resolve } from 'node:path';
import { c, client } from '../database/db.ts';
import { files } from '../services/files.ts';
import { retentionReport, runPolicy } from '../services/retention.ts';

const apply = process.argv.includes('--apply');
const root = join(resolve(process.env.ARCHIVE_DIR ?? 'archives'), new Date().toISOString().replace(/[:.]/g, '-'));
const report = await retentionReport();
console.table(Object.fromEntries(report.map((r) => [r.label, { 'keep (days)': r.keepDays ?? 'forever', approved: r.enabled ? 'yes' : 'no', 'past the limit': r.due ?? 0 }])));
// Uploads that no record refers to any more, for example after an interrupted upload. A day's grace protects uploads in progress.
const used = new Set((await c.attachments.find({}, { projection: { fileId: 1 } }).toArray()).map((a) => String(a.fileId)));
const orphans = (await files.find({ uploadDate: { $lt: new Date(Date.now() - 86_400_000) } }).toArray()).filter((f) => !used.has(String(f._id)));
console.log(`Uploaded files no record refers to: ${orphans.length}`);
if (apply) for (const f of orphans) await files.delete(f._id);
if (!apply) console.log('Report only. Nothing was changed. Add --apply to carry out the approved policies.');
else {
  for (const r of report.filter((x) => x.enabled)) console.log(`${r.label}: ${await runPolicy(r.category, root)} removed`);
  console.log(`Archive folder (for policies that archive): ${root}`);
}
await client.close();
