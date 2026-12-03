'use client';
import { useState, type ReactNode } from 'react';
import { PageHead, Tabs } from '@/components/ui';
import { t, useLanguage } from '@/i18n';
import adminEn from '../../../docs/manuals/administrator.md';
import adminSi from '../../../docs/manuals/administrator.si.md';
import approverEn from '../../../docs/manuals/approver.md';
import approverSi from '../../../docs/manuals/approver.si.md';
import employeeEn from '../../../docs/manuals/employee.md';
import employeeSi from '../../../docs/manuals/employee.si.md';
import officerEn from '../../../docs/manuals/security-officer.md';
import officerSi from '../../../docs/manuals/security-officer.si.md';
import startEn from '../../../docs/user-guide.md';
import startSi from '../../../docs/user-guide.si.md';

// The same files as in the documentation folder, so the two never differ.
const TEXT = { 'user-guide': [startEn, startSi], employee: [employeeEn, employeeSi], approver: [approverEn, approverSi], 'security-officer': [officerEn, officerSi], administrator: [adminEn, adminSi] };
type Name = keyof typeof TEXT;
// eslint-disable-next-line @typescript-eslint/no-require-imports -- collects the whole folder at build time
const picture = (file: string): string => (require(`../../../docs/images/${file}.webp`) as { default: { src: string } }).default.src;

/** Draws the few kinds of Markdown these guides use. Nothing is inserted as HTML. */
function draw(source: string, open: (n: Name) => void) {
  const inline = (s: string): ReactNode[] => s.split(/(\*\*.+?\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/).map((x, i) => {
    if (x.startsWith('**')) return <strong key={i}>{x.slice(2, -2)}</strong>;
    if (x.startsWith('`')) return <code key={i}>{x.slice(1, -1)}</code>;
    const link = /^\[(.+)\]\((.+)\)$/.exec(x), name = link && (/([\w-]+)(\.si)?\.md$/.exec(link[2])?.[1] as Name);
    return !link ? x : name && name in TEXT ? <button key={i} type="button" className="linkish" onClick={() => open(name)}>{link[1]}</button> : link[1];
  });
  const cells = (row: string) => row.slice(1, -1).split('|').map((c) => c.trim());
  const heads: string[] = [];
  const body = source.replace(/\r/g, '').split(/\n{2,}/).map((block, i) => {
    const lines = block.trim().split('\n'), first = lines[0];
    if (/^# /.test(first) || /^\[(English|සිංහල)\]\([^)]+\)$/.test(block.trim())) return null;
    if (first.startsWith('## ')) { heads.push(first.slice(3)); return <h2 key={i} id={`part-${heads.length}`}>{first.slice(3)}</h2>; }
    const image = /^!\[(.*)\]\(images\/([\w-]+)\.webp\)$/.exec(first);
    if (image) return <figure key={i}><img src={picture(image[2])} alt={image[1]} loading="lazy" /><figcaption>{image[1]}</figcaption></figure>;
    if (first.startsWith('|')) return <div key={i} className="tablebox panel" tabIndex={0}><table><thead><tr>{cells(first).map((c, k) => <th key={k} scope="col">{inline(c)}</th>)}</tr></thead>
      <tbody>{lines.slice(2).map((r, k) => <tr key={k}>{cells(r).map((c, n) => <td key={n}>{inline(c)}</td>)}</tr>)}</tbody></table></div>;
    if (/^(\d+\.|-) /.test(first)) {
      const items: [string, string[]][] = [];
      for (const l of lines) if (/^\s+- /.test(l)) items.at(-1)![1].push(l.trim().slice(2)); else items.push([l.replace(/^(\d+\.|-) /, ''), []]);
      const List = first.startsWith('-') ? 'ul' : 'ol';
      return <List key={i}>{items.map(([text, more], k) => <li key={k}>{inline(text)}{more.length > 0 && <ul>{more.map((m, n) => <li key={n}>{inline(m)}</li>)}</ul>}</li>)}</List>;
    }
    return <p key={i}>{inline(lines.join(' '))}</p>;
  });
  return { heads, body };
}

export function Guide() {
  const { lang } = useLanguage(), [name, setName] = useState<Name>('user-guide');
  const open = (n: Name) => { setName(n); window.scrollTo(0, 0); };
  const { heads, body } = draw(TEXT[name][lang === 'si' ? 1 : 0], open);
  return <><PageHead title={t('Documentation')} />
    <Tabs label={t('Documentation')} value={name} onChange={open} items={[['user-guide', t('Start here')], ['employee', t('Employees')], ['approver', t('Managers and executives')], ['security-officer', t('Security officers')], ['administrator', t('Administrators and HR')]]} />
    <div className="guide"><nav className="panel" aria-label={t('On this page')}><h2>{t('On this page')}</h2>{heads.map((h, i) => <a key={h} href={`#part-${i + 1}`}>{h}</a>)}</nav><article key={name + lang}>{body}</article></div></>;
}
