import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import PDFDocument from 'pdfkit';
import { config } from '../config/config.ts';
import { tr } from '../utils/language.ts';
import { getLogo, getSettings } from './settings.ts';
import { TIME_ZONE, TYPE_NAMES, words } from '../../../shared/domain.ts';
import type { Cell } from './spreadsheet.ts';

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const localTime = (d: Date | string | null | undefined) => (d ? fmt.format(new Date(d)).replace(',', '') : '');

type Doc = PDFKit.PDFDocument;
const FONTS = resolve(import.meta.dirname, '../../assets/fonts');
function create(options: PDFKit.PDFDocumentOptions) {
  const doc = new PDFDocument(options);
  return doc.registerFont('sinhala', `${FONTS}/NotoSansSinhala-Regular.ttf`).registerFont('sinhala-bold', `${FONTS}/NotoSansSinhala-Bold.ttf`);
}
/** The standard PDF fonts have no Sinhala letters. The embedded font has both scripts and shapes combined letters. */
const face = (doc: Doc, text: string, bold = false) => doc.font(/[඀-෿]/.test(text) ? (bold ? 'sinhala-bold' : 'sinhala') : bold ? 'Helvetica-Bold' : 'Helvetica');

const finish = (doc: Doc) => new Promise<Buffer>((resolve, reject) => {
  const chunks: Buffer[] = [];
  doc.on('data', (c) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
  doc.end();
});
function header(doc: Doc, title: string) {
  const x = doc.page.margins.left, company = getSettings()['branding.company_name'];
  const logo = getLogo() ?? (existsSync(config.LOGO_PATH) ? config.LOGO_PATH : null);
  if (logo) doc.image(logo, x, 28, { fit: [40, 34] });
  face(doc.fillColor('#0f2747'), company, true).fontSize(14).text(company, x + 46, 30);
  face(doc.fillColor('#475569'), title).fontSize(10).text(title, x + 46, 48);
  doc.fillColor('#111827');
}

export function passPdf(p: any, qr: Buffer) {
  const doc = create({ size: 'A5', margin: 32, info: { Title: p.passNo } });
  header(doc, tr('Digital gate pass'));
  const width = doc.page.width - 64;
  doc.moveTo(32, 72).lineTo(32 + width, 72).strokeColor('#cbd5e1').stroke();
  doc.font('Helvetica-Bold').fontSize(16).text(p.passNo, 32, 84);
  const kind = `${tr(TYPE_NAMES[p.type as 'VISITOR'] ?? words(p.type))}   ${tr(words(p.status))}`;
  face(doc, kind).fontSize(10).text(kind, 32, 104, { width: width - 140 });
  doc.image(qr, 32 + width - 130, 80, { width: 130 });
  const e = p.employee, v = p.visitor;
  const rows: [string, string][] = [
    ['Name', p.title], ...(e ? [['Employee no.', e.employeeNo] as [string, string]] : []),
    ...(v ? [['Company', v.company || '-'], ['Host', v.hostName]] as [string, string][] : []),
    ...p.facts.map((f: any) => [f.label, f.translate ? tr(String(f.value)) : String(f.value)] as [string, string]),
    ['Department', p.departmentName], ['Reason', p.reasonName], ['Purpose', p.purpose],
    ['Gate', p.gateName ?? tr('Any active gate')], ['Issued', localTime(p.issuedAt)], ['Expected', localTime(p.startsAt)],
    ['Valid', tr('{validFrom} to {validUntil}', { validFrom: localTime(p.validFrom), validUntil: localTime(p.validUntil) })], ...(p.returnDueAt ? [['Return by', localTime(p.returnDueAt)] as [string, string]] : []),
  ];
  let y = 128;
  for (const [key, val] of rows) {
    const k = tr(key), text = val || '-', w = y < 215 ? width - 245 : width - 105;
    face(doc.fillColor('#64748b'), k).fontSize(9).text(k, 32, y, { width: 98 });
    const left = doc.heightOfString(k, { width: 98 });
    face(doc.fillColor('#111827'), text).text(text, 135, y, { width: w });
    y += Math.max(15, left + 4, doc.heightOfString(text, { width: w }) + 4);
  }
  if (p.items.length) {
    y += 6;
    face(doc, tr('Items'), true).text(tr('Items'), 32, y);
    y += 16;
    for (const i of p.items) {
      const line = `${i.quantity} ${i.uom}   ${i.code}   ${i.description}${i.serialNo ? '   ' + tr('S/N {serialNo}', { serialNo: i.serialNo }) : ''}`;
      const h = face(doc, line).heightOfString(line, { width });
      if (y + h > doc.page.height - 50) { doc.addPage(); y = 32; }
      doc.text(line, 32, y, { width });
      y += h + 3;
    }
  }
  if (y > doc.page.height - 70) { doc.addPage(); y = 32; }
  const note = tr('Validity is always checked live at the gate. This print is not proof of authorisation by itself.');
  face(doc.fillColor('#64748b'), note).fontSize(8).text(note, 32, y + 10, { width });
  return finish(doc);
}

export function tablePdf(title: string, subtitle: string, head: string[], rows: Cell[][]) {
  const doc = create({ size: 'A4', layout: 'landscape', margin: 32, bufferPages: true, info: { Title: title } });
  header(doc, `${title}   ${subtitle}`);
  const total = doc.page.width - 64, bottom = doc.page.height - 44;
  const weight = head.map((h, c) => Math.min(34, Math.max(h.length, 6, ...rows.slice(0, 100).map((r) => String(r[c] ?? '').length))));
  const sum = weight.reduce((a, b) => a + b, 0), widths = weight.map((w) => (w / sum) * total);
  let y = 78;
  const line = (cells: Cell[], bold: boolean) => {
    doc.fontSize(7.5);
    const texts = cells.map((c) => String(c ?? ''));
    const h = Math.max(...texts.map((s, c) => face(doc, s, bold).heightOfString(s || ' ', { width: widths[c] - 6 }))) + 6;
    if (y + h > bottom) { doc.addPage(); y = 32; if (!bold) line(head, true); }
    if (bold) doc.rect(32, y, total, h).fill('#e2e8f0').fillColor('#111827');
    let x = 32;
    texts.forEach((s, c) => { face(doc, s, bold).text(s, x + 3, y + 3, { width: widths[c] - 6 }); x += widths[c]; });
    y += h;
    doc.moveTo(32, y).lineTo(32 + total, y).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
  };
  line(head, true);
  rows.forEach((r) => line(r, false));
  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fillColor('#64748b').fontSize(8).text(`${i + 1} / ${count}`, 32, doc.page.height - 28, { width: total, align: 'right' });
  }
  return finish(doc);
}
