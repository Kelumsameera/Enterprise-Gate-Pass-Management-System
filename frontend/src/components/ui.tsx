'use client';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type Ref, type KeyboardEvent, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import type { PassStatus } from '@shared/domain';
import { useData } from '@/hooks/data';
import type { ApiError } from '@/services/api';
import { STATUS, type Tone } from '@/utils/format';
import { t } from '@/i18n';
import { Icon, TYPE_ICON, type IconName } from './icons';
import { typeName } from '@/utils/format';

// --- Buttons ---------------------------------------------------------------
type Variant = 'primary' | 'danger' | 'plain' | '';
export const Button = ({ variant = '', icon, busy, big, children, className = '', ...p }: { variant?: Variant; icon?: IconName; busy?: boolean; big?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" {...p} disabled={p.disabled || busy} className={`btn ${variant} ${big ? 'big' : ''} ${className}`}>{busy ? <span className="spin" /> : icon && <Icon name={icon} size={big ? 24 : 16} />}{children}</button>
);
export const IconButton = ({ label, icon, children, ...p }: { label: string; icon: IconName } & ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" className="btn plain icon" aria-label={label} data-tip={label} {...p}><Icon name={icon} />{children}</button>
);
export const LinkButton = ({ href, variant = '', icon, children }: { href: string; variant?: Variant; icon?: IconName; children: ReactNode }) => (
  <Link href={href} className={`btn ${variant}`}>{icon && <Icon name={icon} size={16} />}{children}</Link>
);

// --- Form fields -------------------------------------------------------------
interface FieldProps { label: string; error?: string; hint?: ReactNode; wide?: boolean; hideLabel?: boolean }
function useField({ label, error, hint, wide, hideLabel }: FieldProps, required?: boolean) {
  const id = useId(), note = id + 'n';
  return {
    props: { id, className: 'input', 'aria-invalid': error ? true : undefined, 'aria-describedby': error || hint ? note : undefined, required },
    frame: (control: ReactNode) => (
      <div className={`field ${wide ? 'wide full' : ''}`}>
        <label htmlFor={id} className={hideLabel ? 'sr' : undefined}>{label}{required === false && <span className="muted"> {t('(optional)')}</span>}</label>
        {control}
        {(error || hint) && <div id={note} className={error ? 'err' : 'muted small'}>{error || hint}</div>}
      </div>
    ),
  };
}
const split = <T extends FieldProps>({ label, error, hint, wide, hideLabel, ...rest }: T) => [{ label, error, hint, wide, hideLabel }, rest] as const;
export function Input({ icon, ...p }: FieldProps & { icon?: IconName } & InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  const [f, rest] = split(p), { props, frame } = useField(f, p.required);
  const [chosen, setChosen] = useState(''), [shown, setShown] = useState(false);
  if (icon) return frame(<span className="iconed"><Icon name={icon} size={20} /><input {...rest} {...props} type={shown ? 'text' : p.type} />
    {p.type === 'password' && <button type="button" aria-label={t('Show what I type')} aria-pressed={shown} onClick={() => setShown(!shown)}><Icon name={shown ? 'eye' : 'hide'} size={20} /></button>}</span>);
  if (p.type !== 'file') return frame(<input {...rest} {...props} />);
  // The browser words its own file button in the browser's language, so it is replaced by ours.
  return frame(<span className="row file"><input {...rest} {...props} className="sr" onChange={(e) => { setChosen([...(e.target.files ?? [])].map((x) => x.name).join(', ')); rest.onChange?.(e); }} />
    <label htmlFor={props.id} className="btn">{t('Choose a file')}</label><span className="muted small wrap">{!p.multiple && chosen}</span></span>);
}
export function Textarea(p: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const [f, rest] = split(p), { props, frame } = useField(f, p.required);
  return frame(<textarea {...rest} {...props} />);
}
type Options = readonly (readonly [string | number, string])[];
export function Select({ options, groups, empty, ...p }: FieldProps & { options: Options; groups?: readonly (readonly [string, Options])[]; empty?: string } & SelectHTMLAttributes<HTMLSelectElement>) {
  const [f, rest] = split(p), { props, frame } = useField(f, p.required);
  return frame(<select {...rest} {...props}>{empty !== undefined && <option value="">{empty}</option>}{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}{groups?.map(([name, list]) => <optgroup key={name} label={name}>{list.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</optgroup>)}</select>);
}
/** Date, time and date-time picker built on the browser's accessible native control. */
export const DateInput = ({ kind = 'datetime-local', ...p }: { kind?: 'date' | 'time' | 'datetime-local' } & FieldProps & InputHTMLAttributes<HTMLInputElement>) => <Input type={kind} {...p} />;
export const Checkbox = ({ label, hint, ...p }: { label: ReactNode; hint?: string } & InputHTMLAttributes<HTMLInputElement>) => (
  <label className="check"><input type="checkbox" {...p} /><span>{label}{hint && <span className="muted small"><br />{hint}</span>}</span></label>
);
export function Segments<T extends string>({ label, value, options, onChange, show, error, required, wide }: { wide?: boolean; label: string; value: T; options: readonly (readonly [T, string, IconName?])[]; onChange: (v: T) => void; show?: boolean; error?: string; required?: boolean }) {
  const name = useId();
  return <fieldset className={`seg ${wide ? 'full' : ''}`} role="radiogroup"><legend className={show ? 'lbl' : 'sr'}>{label}{required === false && <span className="muted"> {t('(optional)')}</span>}</legend>
    {options.map(([v, l, icon]) => <label key={v}><input type="radio" name={name} required={required} aria-invalid={error ? true : undefined} checked={v === value} onChange={() => onChange(v)} />{icon && <Icon name={icon} size={16} />}{l}</label>)}
    {error && <div className="err" style={{ width: '100%' }}>{error}</div>}</fieldset>;
}
/** `fixed` options are ticked and cannot be changed here. */
export function MultiCheck({ label, options, value, fixed, onChange }: { label: string; options: [number | string, ReactNode][]; fixed?: { values: (number | string)[]; why: string }; value: (number | string)[]; onChange: (v: any[]) => void }) {
  return <fieldset className="field full" style={{ border: 0, padding: 0, margin: 0 }}><legend className="lbl">{label}</legend>
    <div className="checks">{options.map(([v, l]) => <Checkbox key={v} label={l} disabled={fixed?.values.includes(v)} hint={fixed?.values.includes(v) ? fixed.why : undefined} checked={value.includes(v) || !!fixed?.values.includes(v)} onChange={(e) => onChange(e.target.checked ? [...value, v] : value.filter((x) => x !== v))} />)}</div></fieldset>;
}

/** Type-to-search employee selector (ARIA combobox). */
export function EmployeePicker({ value, onChange, ...f }: FieldProps & { value: number | null | undefined; onChange: (id: number | null) => void; required?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState<{ id: number; fullName: string } | null>(null);
  const { props, frame } = useField(f, f.required);
  const selected = useData<any[]>(value && picked?.id !== value ? `/employees/lookup?id=${value}` : null);
  const found = useData<any[]>(text !== null ? `/employees/lookup?q=${encodeURIComponent(text)}` : null);
  const name = picked?.id === value ? picked?.fullName : selected.data?.[0]?.fullName;
  const open = text !== null, options = (open && found.data) || [];
  const pick = (o: any) => { setPicked(o); onChange(o.id); setText(null); };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (open) setActive((a) => Math.max(0, Math.min(options.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1)))); else setText(''); }
    else if (e.key === 'Enter' && options[active]) { e.preventDefault(); pick(options[active]); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); setText(null); }
  };
  return frame(<div className="combo">
    <input {...props} role="combobox" aria-expanded={open} aria-controls={props.id + 'l'} aria-activedescendant={options[active] ? `${props.id}o${active}` : undefined} autoComplete="off" placeholder={t('Search by name or number')}
      value={text ?? (value ? name ?? '' : '')} onFocus={(e) => e.target.select()} onChange={(e) => { setText(e.target.value); setActive(0); if (!e.target.value) onChange(null); }} onKeyDown={key} onBlur={() => setText(null)} />
    <ul role="listbox" id={props.id + 'l'} aria-label={f.label} className={open ? 'options' : 'sr'}>
      {options.map((o, i) => <li key={o.id} id={`${props.id}o${i}`} role="option" aria-selected={i === active} onMouseDown={(e) => { e.preventDefault(); pick(o); }}>{o.fullName}<div className="muted small">{o.employeeNo}, {o.departmentName}</div></li>)}
    </ul>
    {open && found.data && !options.length && <div className="options" style={{ padding: 10 }}>{t('No matching employees')}</div>}
  </div>);
}

/** Photo from the camera or a file, with a preview. The photo is sent by the form that uses it. */
export function PhotoInput({ value, onChange, ...f }: FieldProps & { value: File | null; onChange: (f: File | null) => void; required?: boolean }) {
  const { props, frame } = useField(f, f.required), [url, setUrl] = useState('');
  const choose = (file: File | null) => { if (url) URL.revokeObjectURL(url); setUrl(file ? URL.createObjectURL(file) : ''); onChange(file); };
  return frame(<div className="row file"><input {...props} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="sr" onChange={(e) => { choose(e.target.files?.[0] ?? null); e.target.value = ''; }} required={f.required && !value} />
    <label htmlFor={props.id} className="btn"><Icon name="camera" size={16} />{value ? t('Choose another photo') : t('Add a photo')}</label>
    {value && url && <><img className="thumb" src={url} alt={t('Chosen photo')} /><Button variant="plain" onClick={() => choose(null)}>{t('Remove')}</Button></>}</div>);
}

// --- Feedback ----------------------------------------------------------------
export const Badge = ({ tone = '', children }: { tone?: Tone; children: ReactNode }) => <span className={`badge ${tone}`}>{children}</span>;
/** A gate pass type: its picture and its name. */
export const PassTypeLabel = ({ type }: { type: string }) => <span className="ptype"><span className="tile" data-type={type}><Icon name={TYPE_ICON[type] ?? 'pass'} size={14} /></span>{typeName(type)}</span>;
export const Avatar = ({ name, photoId, size = 30 }: { name: string; photoId?: number | null; size?: number }) => photoId
  ? <img className="avatar" style={{ width: size, height: size }} src={`/api/v1/attachments/${photoId}`} alt="" />
  : <span className="avatar" aria-hidden="true" style={{ width: size, height: size, fontSize: size * 0.4 }}>{name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</span>;
const STATUS_ICON: Record<PassStatus, IconName> = { DRAFT: 'log', PENDING_EXECUTIVE: 'clock', PENDING_MANAGER: 'clock', PENDING_APPROVAL: 'clock', APPROVED: 'check', ISSUED: 'pass', ACTIVE: 'loop', COMPLETED: 'check', REJECTED: 'x', CANCELLED: 'x', EXPIRED: 'clock', REVOKED: 'lock', RECORDED: 'booth' };
/** Colour, picture and words together, so no status depends on colour alone. With the type, a person's open pass says where they are. */
export function StatusBadge({ status, overdue, type }: { status: PassStatus; overdue?: boolean; type?: string }) {
  if (overdue) return <Badge tone="bad"><Icon name="alert" size={13} />{t('Overdue')}</Badge>;
  if (status === 'ACTIVE' && type === 'EMPLOYEE') return <Badge tone="info"><Icon name="out" size={13} />{t('Checked out')}</Badge>;
  if (status === 'ACTIVE' && type === 'VISITOR') return <Badge tone="info"><Icon name="in" size={13} />{t('Checked in')}</Badge>;
  return <Badge tone={STATUS[status][1]}><Icon name={STATUS_ICON[status]} size={13} />{t(STATUS[status][0])}</Badge>;
}
export const Alert = ({ tone = 'bad', children }: { tone?: Tone; children?: ReactNode }) => children ? <div className={`alert ${tone}`} role={tone === 'bad' ? 'alert' : 'status'}><Icon name={tone === 'ok' ? 'check' : 'alert'} /><div className="grow wrap">{children}</div></div> : null;
export const Empty = ({ children, action }: { children: ReactNode; action?: ReactNode }) => <div className="empty"><span className="empty-mark"><Icon name="pass" size={24} /></span><div>{children}</div>{action}</div>;
const Skeleton = ({ rows, page }: { rows: number; page?: boolean }) => <div className={`skeleton ${page ? 'page' : ''}`} role="status"><span className="sr">{t('Loading')}</span>{Array.from({ length: rows }, (_, i) => <i key={i} aria-hidden="true" />)}</div>;
/** The outline of a whole page, until its code and first data are here. */
export const Loading = () => <Skeleton page rows={3} />;
/** Standard loading and error states for a data request. */
export function Loaded({ of, children }: { of: { data?: unknown; error?: ApiError; reload: () => void }; children: ReactNode }) {
  if (of.error && of.data === undefined) return <Empty action={<Button onClick={of.reload}>{t('Try again')}</Button>}>{of.error.message}</Empty>;
  return of.data === undefined ? <Skeleton rows={6} /> : <>{of.error && <Alert tone="warn">{t('{message} Showing the last loaded data.', { message: of.error.message })}</Alert>}{children}</>;
}

// --- Layout --------------------------------------------------------------------
export const Panel = ({ title, action, id, children }: { title?: ReactNode; action?: ReactNode; id?: string; children: ReactNode }) => <section id={id} className="panel">{title && <header><h2>{title}</h2>{action}</header>}{children}</section>;
export function PageHead({ title, crumbs = [], children }: { title: ReactNode; crumbs?: [string, string][]; children?: ReactNode }) {
  return <>
    {crumbs.length > 0 && <nav className="crumbs" aria-label={t('Breadcrumb')}>{crumbs.map(([href, l]) => <span key={href}><Link href={href}>{l}</Link> /</span>)}</nav>}
    <div className="head"><h1>{title}</h1>{children && <div className="row">{children}</div>}</div>
  </>;
}
export function Tabs<T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: [T, string][]; label: string }) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    const i = (items.findIndex(([k]) => k === value) + d + items.length) % items.length;
    onChange(items[i][0]);
    (e.currentTarget.children[i] as HTMLElement).focus();
  };
  return <div className="tabs" role="tablist" aria-label={label} onKeyDown={move}>{items.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={k === value} tabIndex={k === value ? 0 : -1} onClick={(e) => { e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' }); onChange(k); }}>{l}</button>)}</div>;
}
export const Facts = ({ items }: { items: (readonly [string, ReactNode])[] }) => <dl className="facts">{items.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;

/** `side` opens it along the edge of the screen, so the list behind it stays in view. */
export function Modal({ title, onClose, wide, side, children }: { title: string; onClose: () => void; wide?: boolean; side?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} className={side ? 'drawer' : wide ? 'wide' : ''} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <header><h2 id={id}>{title}</h2><button type="button" className="btn plain icon" aria-label={t('Close')} onClick={onClose}><Icon name="x" /></button></header>
    <div className="body">{children}</div>
  </dialog>;
}
export const FormActions = ({ busy, onCancel, label = t('Save'), variant = 'primary' }: { busy: boolean; onCancel: () => void; label?: string; variant?: Variant }) => (
  <div className="actions full"><Button onClick={onCancel}>{t('Cancel')}</Button><Button type="submit" variant={variant} busy={busy}>{label}</Button></div>
);
/** Confirmation, optionally collecting a reason. */
export function Confirm({ title, text, label, danger, reason, onConfirm, onClose }: { title: string; text: ReactNode; label: string; danger?: boolean; reason?: string; onConfirm: (reason: string) => Promise<unknown>; onClose: () => void }) {
  const [value, setValue] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <Modal title={title} onClose={onClose}><form className="stack" onSubmit={async (e) => {
    e.preventDefault(); setBusy(true); setError('');
    try { await onConfirm(value.trim()); onClose(); } catch (x) { setError((x as Error).message); setBusy(false); }
  }}>
    <div>{text}</div>
    {reason && <Textarea label={reason} required maxLength={300} value={value} onChange={(e) => setValue(e.target.value)} />}
    <Alert>{error}</Alert>
    <FormActions busy={busy} onCancel={onClose} label={label} variant={danger ? 'danger' : 'primary'} />
  </form></Modal>;
}

// --- Tables --------------------------------------------------------------------
export interface Column<T> { label: string; render: (row: T) => ReactNode; right?: boolean; sort?: string }
export function Table<T extends { id?: number | string }>({ columns, rows, busy, empty, sort, onSort, caption }: { columns: Column<T>[]; rows: T[]; busy?: boolean; empty?: ReactNode; sort?: { key: string; dir: 'asc' | 'desc' }; onSort?: (k: string) => void; caption: string }) {
  if (!rows.length) return <Empty>{empty ?? t('Nothing to show yet.')}</Empty>;
  return <div className={`tablebox ${busy ? 'busy' : ''}`}><table className="cards"><caption className="sr">{caption}</caption>
    <thead><tr>{columns.map((c, i) => { const on = c.sort && sort?.key === c.sort; return <th key={i} scope="col" className={c.right ? 'r' : ''} aria-sort={on ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      {c.sort && onSort ? <button type="button" onClick={() => onSort(c.sort!)}>{c.label}{on && (sort!.dir === 'asc' ? ' ↑' : ' ↓')}</button> : c.label || <span className="sr">{t('Actions')}</span>}</th>; })}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={r.id ?? i}>{columns.map((c, j) => <td key={j} data-label={c.label} className={c.right ? 'r' : ''}>{c.render(r)}</td>)}</tr>)}</tbody>
  </table></div>;
}
export function Pager({ meta, onPage }: { meta?: { page: number; pageSize: number; total: number }; onPage: (p: number) => void }) {
  if (!meta || (meta.total <= meta.pageSize && meta.page === 1)) return null;
  const pages = Math.max(1, Math.ceil(meta.total / meta.pageSize));
  return <nav className="pager" aria-label={t('Pages')}><span className="muted small num">{t('Page {page} of {pages}, {en} records', { page: meta.page, pages, en: meta.total.toLocaleString('en') + (meta.total >= 10_000 ? '+' : '') })}</span>
    <Button disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)}>{t('Previous')}</Button><Button disabled={meta.page >= pages} onClick={() => onPage(meta.page + 1)}>{t('Next')}</Button></nav>;
}
