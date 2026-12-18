// Uploaded files are kept in the shared database, so every server can read them.
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { GridFSBucket, type ObjectId } from 'mongodb';
import { database } from '../database/db.ts';
import { invalid } from '../utils/errors.ts';
import { scanUpload } from './scan.ts';

/** The list of stored files. metadata.scan: CLEAN, INFECTED (in quarantine) or missing (stored without a scanner). */
export const stored = database.collection('files.files');
export const files = new GridFSBucket(database, { bucketName: 'files' });
/** Every stored file passes the virus scanner first, when one is configured. */
export async function store(b: Buffer): Promise<ObjectId> {
  const { scanned } = await scanUpload(b);
  const up = files.openUploadStream('attachment', { metadata: scanned ? { scan: 'CLEAN', scannedAt: new Date() } : {} });
  await pipeline([b], up);
  return up.id;
}
/** Quarantined files stay in the store for the administrator, but no page can open them. */
export const quarantined = async (id: ObjectId) => (await stored.countDocuments({ _id: id, 'metadata.scan': 'INFECTED' })) > 0;
export const readFile = (id: ObjectId) => buffer(files.openDownloadStream(id));
export const remove = (id?: ObjectId) => id && files.delete(id).catch(() => {});

/** The type is decided from the file's leading bytes, never from the browser's claim. */
const SIGNATURES: [string, (b: Buffer) => boolean][] = [
  ['application/pdf', (b) => b.subarray(0, 5).toString('latin1') === '%PDF-'],
  ['image/png', (b) => b.readUInt32BE(0) === 0x89504e47],
  ['image/jpeg', (b) => b.readUIntBE(0, 3) === 0xffd8ff],
];
export function sniff(b: unknown, imageOnly = false): [Buffer, string] {
  if (!Buffer.isBuffer(b) || b.length < 8) throw invalid('Choose a file to upload.');
  const mime = SIGNATURES.find(([, test]) => test(b))?.[0];
  if (!mime || (imageOnly && mime === 'application/pdf')) throw invalid(imageOnly ? 'Use a PNG or JPEG image.' : 'Use a PDF, PNG or JPEG file.');
  return [b, mime];
}

const bad = () => invalid('This image could not be read. Choose another one.');
/** Keeps only what is needed to draw the picture: no location, camera details, comments or hidden data after the end. */
export function cleanImage(raw: unknown, maxSide = 4096): [Buffer, string] {
  const [b, mime] = sniff(raw, true), keep: Buffer[] = [];
  let width = 0, height = 0, at: number;
  if (mime === 'image/png') {
    keep.push(b.subarray(0, 8));
    for (at = 8; ;) {
      if (at + 12 > b.length) throw bad();
      const end = at + 12 + b.readUInt32BE(at), type = b.toString('latin1', at + 4, at + 8);
      if (end > b.length) throw bad();
      if (type === 'IHDR') { width = b.readUInt32BE(at + 8); height = b.readUInt32BE(at + 12); }
      if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'gAMA', 'sRGB'].includes(type)) keep.push(b.subarray(at, end));
      if (type === 'IEND') break;
      at = end;
    }
  } else {
    keep.push(b.subarray(0, 2));
    for (at = 2; ;) {
      if (at + 4 > b.length || b[at] !== 0xff) throw bad();
      const marker = b[at + 1], end = at + 2 + b.readUInt16BE(at + 2);
      if (end > b.length) throw bad();
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) { height = b.readUInt16BE(at + 5); width = b.readUInt16BE(at + 7); }
      if (marker === 0xda) { const last = b.lastIndexOf(Buffer.from([0xff, 0xd9])); if (last < end) throw bad(); keep.push(b.subarray(at, last + 2)); break; }
      // APP1 to APP15 and comments hold metadata. APP14 says how colours are stored.
      if (!((marker > 0xe0 && marker <= 0xef && marker !== 0xee) || marker === 0xfe)) keep.push(b.subarray(at, end));
      at = end;
    }
  }
  if (!width || !height) throw bad();
  if (width > maxSide || height > maxSide) throw invalid('Use an image of at most {max} by {max} pixels.', undefined, { max: maxSide });
  return [Buffer.concat(keep), mime];
}
