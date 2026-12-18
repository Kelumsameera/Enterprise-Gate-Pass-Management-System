import type { QuarantinedFile } from '../../../shared/api.ts';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { c, nextId, tx, type Tx } from '../database/db.ts';
import { can, route } from '../middleware/route.ts';
import { audit } from '../services/audit.ts';
import { live } from '../services/events.ts';
import { cleanImage, files, quarantined, remove, sniff, store, stored } from '../services/files.ts';
import { conflict, invalid, notFound } from '../utils/errors.ts';
import { lockPass } from '../workflows/lifecycle.ts';
import { joinAll, mustExist } from '../utils/query.ts';
import { visibleDocuments } from './passes.ts';

const MAX = 5 * 1024 * 1024, PHOTO = 2 * 1024 * 1024;
const name = z.object({ filename: z.string().trim().min(1).max(150).transform((s) => s.replace(/[^\p{L}\p{N} ._()-]/gu, '_')) });

route('POST /passes/:id/attachments', {
  summary: 'Attach a supporting document to my draft', upload: MAX, query: name,
  handler: async ({ body, id, query, ...ctx }) => {
    const [file, mime] = sniff(body), key = await store(file);
    return tx(async (t) => {
      const p = await lockPass(t, id());
      if (p.requesterId !== ctx.user.id) throw notFound('Gate pass');
      if (p.status !== 'DRAFT' && p.status !== 'RECORDED') throw conflict('Documents can only be added to drafts.');
      if ((await c.attachments.countDocuments({ passId: p._id }, t.o)) >= 5) throw invalid('Attach at most 5 documents.');
      const _id = await nextId('attachments');
      await t.add('attachments', { _id, passId: p._id, employeeId: null, filename: query.filename, mime, size: file.length, fileId: key, uploadedBy: ctx.user.id, createdAt: new Date() });
      await audit(t, ctx, 'attachment.add', 'gate_pass', p._id, { filename: query.filename });
      return { id: _id };
    }).catch(async (e) => { await remove(key); throw e; });
  },
});
route('DELETE /attachments/:id', {
  summary: 'Remove a document from my draft',
  handler: async ({ id, ...ctx }) => {
    const key = await tx(async (t) => {
      const a = await c.attachments.findOne({ _id: id(), passId: { $ne: null } }, t.o), p = a && (await lockPass(t, a.passId));
      if (!p || p.requesterId !== ctx.user.id || p.status !== 'DRAFT') throw notFound('Document');
      await c.attachments.deleteOne({ _id: a._id }, t.o);
      await audit(t, ctx, 'attachment.remove', 'gate_pass', p._id);
      return a.fileId;
    });
    await remove(key);
  },
});
/** One photo per employee or account. The new one replaces the old one. */
async function setPhoto(body: unknown, owner: object, check: (t: Tx) => Promise<unknown>) {
  const [file, mime] = cleanImage(body), key = await store(file);
  const out = await tx(async (t) => {
    const prev = await c.attachments.findOneAndDelete(owner, t.o), _id = await nextId('attachments');
    await t.add('attachments', { _id, passId: null, employeeId: null, ...owner, filename: 'photo', mime, size: file.length, fileId: key, createdAt: new Date() });
    await check(t);
    return { id: _id, old: prev?.fileId };
  }).catch(async (e) => { await remove(key); throw e; });
  await remove(out.old);
  return { id: out.id };
}
route('PUT /employees/:id/photo', {
  summary: 'Set the identity photo of an employee, shown at gate verification', perm: 'employee.manage', upload: PHOTO,
  handler: async ({ body, id, ...ctx }) => { await setPhoto(body, { employeeId: id() }, async (t) => { await mustExist(t, { employees: [id()] }); await audit(t, ctx, 'employee.photo', 'employee', id()); }); },
});
route('PUT /profile/photo', {
  summary: 'Set my own profile photo', upload: PHOTO,
  handler: ({ body, ...ctx }) => setPhoto(body, { userId: ctx.user.id }, (t) => audit(t, ctx, 'profile.photo', 'user', ctx.user.id)),
});
route('DELETE /profile/photo', {
  summary: 'Remove my own profile photo',
  handler: async (ctx) => {
    const a = await tx(async (t) => {
      const found = await c.attachments.findOneAndDelete({ userId: ctx.user.id }, t.o);
      if (found) await audit(t, ctx, 'profile.photo_removed', 'user', ctx.user.id);
      return found;
    });
    await remove(a?.fileId);
  },
});
route('PUT /branding/logo', {
  summary: 'Upload the company logo', perm: 'settings.manage', upload: PHOTO,
  handler: async ({ body, ...ctx }) => {
    const { id } = await setPhoto(body, { logo: true }, (t) => audit(t, ctx, 'settings.logo', 'settings'));
    await tx(async (t) => {
      await c.system_settings.updateOne({ _id: 'branding.logo' as any }, { $set: { value: id, updatedBy: ctx.user.id, updatedAt: new Date() } }, { ...t.o, upsert: true });
      await live(t, { topic: 'settings' });
    });
  },
});
route('POST /passes/:id/meter-photo', {
  summary: 'Add a photo of the odometer while recording a vehicle movement', perm: ['gate.record', 'vehicle.correct'], upload: MAX,
  handler: async ({ body, id, ...ctx }) => {
    const [file, mime] = cleanImage(body, 8000), key = await store(file);
    return tx(async (t) => {
      const p = await c.gate_passes.findOne({ _id: id(), type: 'VEHICLE', status: { $in: ['ISSUED', 'ACTIVE'] } }, t.o);
      const mine = can(ctx.user, 'vehicle.correct') || (await c.gate_verifications.findOne({ passId: id(), officerId: ctx.user.id, createdAt: { $gt: new Date(Date.now() - 3600_000) } }, t.o));
      if (!p || !mine) throw notFound('Gate pass');
      if ((await c.attachments.countDocuments({ passId: id(), meter: true }, t.o)) >= 10) throw invalid('This pass already has enough photos.');
      const _id = await nextId('attachments');
      await t.add('attachments', { _id, passId: id(), employeeId: null, meter: true, filename: 'Meter photo', mime, size: file.length, fileId: key, uploadedBy: ctx.user.id, createdAt: new Date() });
      await audit(t, ctx, 'attachment.add', 'gate_pass', id(), { filename: 'Meter photo' });
      return { id: _id };
    }).catch(async (e) => { await remove(key); throw e; });
  },
});
route('GET /attachments/:id', {
  summary: 'Download a document or photo I am allowed to see',
  handler: async ({ user, id, res }) => {
    const photos = can(user, ['employee.view', 'employee.manage', 'gate.record']);
    const a = await c.attachments.findOne({ _id: id() });
    if (!a || !(a.logo ? true : a.userId ? photos || a.userId === user.id : a.employeeId ? photos || a.employeeId === user.employeeId : await c.gate_passes.countDocuments({ _id: a.passId, ...visibleDocuments(user) }))) throw notFound('Document');
    if (await quarantined(a.fileId)) throw conflict('The virus scanner found a problem in this file, so it cannot be opened. Ask an administrator.', 'QUARANTINED');
    res.set({ 'Content-Type': a.mime, 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': `${a.mime === 'application/pdf' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(a.filename)}` });
    await pipeline(files.openDownloadStream(a.fileId), res);
  },
});

route('GET /quarantine', {
  summary: 'Stored files in which the virus scanner found something', perm: 'system.health',
  handler: async (): Promise<QuarantinedFile[]> => {
    const found = await stored.find({ 'metadata.scan': 'INFECTED' }).sort({ 'metadata.scannedAt': -1 }).limit(100).toArray();
    const rows = await c.attachments.find({ fileId: { $in: found.map((f) => f._id) } }).toArray();
    await joinAll(rows, [['gate_passes', 'passId', 'passNo', 'passNo']]);
    return found.flatMap((f) => { const a = rows.find((r) => String(r.fileId) === String(f._id)); return a ? [{ id: a._id, filename: a.filename, passId: a.passId, passNo: a.passNo ?? null, virus: f.metadata!.virus, foundAt: f.metadata!.scannedAt }] : []; });
  },
});
route('DELETE /quarantine/:id', {
  summary: 'Delete a quarantined file for good', perm: 'settings.manage',
  handler: async ({ id, ...ctx }) => {
    const a = await c.attachments.findOne({ _id: id() });
    if (!a || !(await quarantined(a.fileId))) throw notFound('Document');
    await tx(async (t) => {
      await c.attachments.deleteOne({ _id: a._id }, t.o);
      await audit(t, ctx, 'attachment.quarantine_deleted', 'attachment', a._id, { passId: a.passId, filename: a.filename });
    });
    await remove(a.fileId);
  },
});
