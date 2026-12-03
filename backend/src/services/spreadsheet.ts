// Minimal CSV and XLSX reading/writing on top of node:zlib (an .xlsx file is zipped XML).
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { invalid } from '../utils/errors.ts';

export type Cell = string | number | null;

/** Text that a spreadsheet would run as a formula is prefixed so it stays text. */
const safeText = (s: string) => (/^[=+\-@\t\r]/.test(s) ? "'" + s : s);

export function toCsv(head: string[], rows: Cell[][]) {
  const q = (v: Cell) => {
    if (v === null) return '';
    const s = typeof v === 'number' ? String(v) : safeText(v);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return Buffer.from('﻿' + [head, ...rows].map((r) => r.map(q).join(',')).join('\r\n'), 'utf8');
}

const esc = (s: string) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const colName = (i: number): string => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

export function toXlsx(sheet: string, head: string[], rows: Cell[][]) {
  // Inline strings are never evaluated as formulas, so values keep their exact text.
  const cell = (v: Cell, r: number, c: number, style = '') =>
    v === null ? '' : typeof v === 'number' ? `<c r="${colName(c)}${r}"${style}><v>${v}</v></c>`
      : `<c r="${colName(c)}${r}" t="inlineStr"${style}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  const body = [head, ...rows].map((row, i) => `<row r="${i + 1}">${row.map((v, c) => cell(v, i + 1, c, i ? '' : ' s="1"')).join('')}</row>`).join('');
  const cols = head.map((h, c) => {
    const w = Math.min(50, Math.max(h.length, ...rows.slice(0, 200).map((r) => String(r[c] ?? '').length)) + 2);
    return `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`;
  }).join('');
  const x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip({
    '[Content_Types].xml': `${x}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${ct}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${x}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${x}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${esc(sheet.replace(/[\\/?*[\]:"]/g, ' ').slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${x}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `${x}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `${x}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${body}</sheetData></worksheet>`,
  });
}

function zip(files: Record<string, string>) {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), n = Buffer.from(name);
    const h = Buffer.alloc(26); // fields shared by the local and central headers
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x800, 2); h.writeUInt16LE(8, 4); h.writeUInt32LE(0x00210000, 6);
    h.writeUInt32LE(crc32(raw), 10); h.writeUInt32LE(data.length, 14); h.writeUInt32LE(raw.length, 18); h.writeUInt16LE(n.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), h, n, data]);
    central.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00'), h, tail, n]));
    parts.push(local);
    offset += local.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

function unzip(b: Buffer, wanted: RegExp) {
  const end = b.lastIndexOf(Buffer.from('PK\x05\x06'));
  if (end < 0) throw invalid('The file is not a valid XLSX workbook.');
  const out: Record<string, string> = {};
  let p = b.readUInt32LE(end + 16);
  for (let i = b.readUInt16LE(end + 10); i > 0; i--) {
    const [nl, el, cl] = [28, 30, 32].map((o) => b.readUInt16LE(p + o));
    const name = b.toString('utf8', p + 46, p + 46 + nl);
    if (wanted.test(name)) {
      const at = b.readUInt32LE(p + 42);
      const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
      const data = b.subarray(start, start + b.readUInt32LE(p + 20));
      // The output cap stops decompression bombs.
      out[name] = (b.readUInt16LE(p + 10) ? inflateRawSync(data, { maxOutputLength: 50_000_000 }) : data).toString('utf8');
    }
    p += 46 + nl + el + cl;
  }
  return out;
}
const unesc = (s: string) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (_, d, h, n) =>
  n ? ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as any)[n.toLowerCase()] : String.fromCodePoint(d ? +d : parseInt(h, 16)));
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => unesc(m[1])).join('');

function readXlsx(b: Buffer): string[][] {
  const f = unzip(b, /^xl\/(sharedStrings|worksheets\/sheet1)\.xml$/);
  const sheet = f['xl/worksheets/sheet1.xml'];
  if (!sheet) throw invalid('The workbook has no first sheet.');
  const shared = [...(f['xl/sharedStrings.xml'] ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));
  return [...sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) => {
    const row: string[] = [];
    for (const c of r[1].matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const letters = /r="([A-Z]{1,3})\d/.exec(c[1])?.[1];
      const col = letters ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
      const type = /t="(\w+)"/.exec(c[1])?.[1], v = /<v>([^<]*)<\/v>/.exec(c[2] ?? '')?.[1] ?? '';
      row[col] = type === 's' ? shared[+v] ?? '' : type === 'inlineStr' ? texts(c[2]) : unesc(v);
    }
    return Array.from(row, (x) => x ?? '');
  });
}

function readCsv(s: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  s = s.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === ',' || ch === '\n') {
      rows.at(-1)!.push(cell);
      cell = '';
      if (ch === '\n') rows.push([]);
    } else if (ch !== '\r') cell += ch;
  }
  rows.at(-1)!.push(cell);
  return rows;
}

/** Reads a CSV or XLSX upload into objects keyed by the normalised header row. */
export function readTable(file: unknown): Record<string, string>[] {
  if (!Buffer.isBuffer(file) || !file.length) throw invalid('Choose a file to import.');
  let rows: string[][];
  try {
    rows = file.subarray(0, 2).toString('latin1') === 'PK' ? readXlsx(file) : readCsv(new TextDecoder('utf-8', { fatal: true }).decode(file));
  } catch (e: any) {
    throw e.status ? e : invalid('The file could not be read. Use CSV (UTF-8) or XLSX.');
  }
  rows = rows.filter((r) => r.some((c) => c.trim()));
  const head = (rows.shift() ?? []).map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
