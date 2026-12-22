'use client';
// Central administration settings. The server checks every value again.
import Link from 'next/link';
import type { Health as HealthAnswer, Json, QuarantinedFile } from '@shared/api';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PASS_TYPES, type NotificationCategory } from '@shared/domain';
import { FIELDS } from '@shared/fields';
import { Icon, type IconName } from '@/components/icons';
import { Alert, Button, Checkbox, Confirm, Empty, Facts, FormActions, Input, Loaded, Modal, MultiCheck, PageHead, Pager, Panel, PassTypeLabel, Select, Table, Tabs, Textarea } from '@/components/ui';
import { ClearNotifications, NotificationList } from '@/components/notifications';
import { useData, useForm } from '@/hooks/data';
import { local, mark, say, t } from '@/i18n';
import { useSession } from '@/providers/session';
import { api, jpeg, request } from '@/services/api';
import { dateTime, typeName, words } from '@/utils/format';
import { Retention } from './retention';

type Item = [key: string, label: string, hint?: string];
interface Section { key: string; label: string; icon: IconName; about: string; items: Item[]; links?: [string, string, string[]][] }
const SECTIONS: Section[] = [
  { key: 'organisation', label: mark('Organisation'), icon: 'building', about: mark('The name and look people see on every page, pass and report.'), links: [['/employees', mark('Employees'), ['employee.view', 'employee.manage']], ['/departments', mark('Departments'), ['department.manage']], ['/users', mark('Users and roles'), ['user.manage', 'role.manage']]],
    items: [['branding.company_name', mark('Company name')], ['branding.contact', mark('Contact details'), mark('Printed on gate passes')], ['branding.accent', mark('Accent colour'), mark('Choose a colour that white text is easy to read on')]] },
  { key: 'types', label: mark('Gate pass types'), icon: 'pass', about: mark('Turn types on or off, and set their number prefix and how long they can be used after the expected time.'), links: [['/workflows', mark('Approvals and reasons'), ['workflow.manage']]],
    items: [['pass.early_minutes', mark('Usable before the expected time (minutes)')], ['pass.due_soon_minutes', mark('Warn before the return time (minutes)')], ['return.max_days', mark('Returnable items must come back within (days)'), mark('0 means no limit')], ['approval.distinct_approvers', mark('Each approval level needs a different person')]] },
  { key: 'goods', label: mark('Vehicles and goods'), icon: 'truck', about: mark('Lists people choose from, and checks at the gate. Meter readings are always required.'), links: [['/vehicles', mark('Vehicles'), ['vehicle.manage', 'vehicle.correct']]],
    items: [['lists.vehicle_types', mark('Vehicle types'), mark('One per line')], ['lists.scrap_categories', mark('Scrap categories'), mark('One per line')], ['lists.units', mark('Units'), mark('One per line')], ['vehicle.require_meter_photo', mark('A photo of the odometer is required')], ['gate.scrap_tolerance_percent', mark('Scrap may differ from the approved quantity by (%)')]] },
  { key: 'gate', label: mark('Gates and guardroom'), icon: 'gate', about: mark('How officers verify passes, and who is informed of guardroom records.'), links: [['/gates', mark('Gates'), ['gate.manage']]],
    items: [['gate.allow_manual_lookup', mark('Officers may find passes without a QR code')], ['gate.enforce_operating_hours', mark('Refuse movements outside gate operating hours')], ['gate.min_seconds_between_movements', mark('Minimum seconds between movements of one pass')], ['guardroom.procedure', mark('Approved guardroom procedure'), mark('Its name or document number. Movements on guardroom records stay off while this is empty.')]] },
  { key: 'security', label: mark('Sign-in and security'), icon: 'key', about: mark('Who can ask for an account, and how long people stay signed in.'),
    items: [['auth.registration', mark('People can ask for an account themselves')], ['auth.session_idle_minutes', mark('Sign out after inactivity (minutes)')], ['auth.session_max_hours', mark('Longest session (hours)')], ['auth.require_admin_mfa', mark('Administrators must use multi-factor sign-in')]] },
  { key: 'language', label: mark('Language and reports'), icon: 'log', about: mark('Dates and times always use Sri Lanka time.'),
    items: [['language.default', mark('Language before sign-in and for new accounts')], ['language.report', mark('Language of exported reports')], ['language.terms', mark('Company terms, such as designations'), mark('One per line: English = Sinhala. Names of departments, gates, reasons and approval steps are set where they are edited.')]] },
];
const CHOICES: Record<string, [string, string][]> = {
  'language.default': [['en', 'English'], ['si', 'සිංහල']],
  'language.report': [['user', mark("The reader's language")], ['en', 'English'], ['si', 'සිංහල']],
};
const LONG = ['language.terms', 'lists.vehicle_types', 'lists.scrap_categories', 'lists.units'];
type Form = ReturnType<typeof useForm<Record<string, any>>>;

function Setting({ f, initial, item: [k, label, hint] }: { f: Form; initial: Record<string, any>; item: Item }) {
  const p = { label: t(label), hint: hint && t(hint), ...f.bind(k) };
  if (typeof initial[k] === 'boolean') return <Checkbox label={t(label)} {...f.check(k)} />;
  if (CHOICES[k]) return <Select {...p} options={CHOICES[k].map(([v, l]) => [v, t(l)])} />;
  if (LONG.includes(k)) return <Textarea {...p} rows={k === 'language.terms' ? 6 : 8} wide={k === 'language.terms'} />;
  if (k === 'branding.accent') return <Input {...p} type="color" />;
  return <Input {...p} required={!['branding.contact', 'guardroom.procedure'].includes(k)} type={typeof initial[k] === 'number' ? 'number' : 'text'} min="0" step={k.endsWith('percent') ? '0.1' : undefined} />;
}
function Types({ f }: { f: Form }) {
  const [edit, setEdit] = useState<(typeof PASS_TYPES)[number] | null>(null), need: string[] = f.values['fields.required'], optional = edit ? FIELDS[edit].filter((x) => !x.required) : [];
  const cell = (k: string, label: string, number = false) => <Input hideLabel label={label} required error={f.errors[k]} type={number ? 'number' : 'text'} min="0" maxLength={5} value={f.values[k]} onChange={(e) => f.set({ [k]: e.target.value })} />;
  return <><Table caption={t('Gate pass types')} rows={PASS_TYPES.map((id) => ({ id, k: id.toLowerCase() }))} columns={[
    { label: t('Type'), render: (r) => <div><PassTypeLabel type={r.id} />{r.id === 'TEMPORARY_GUARDROOM' && <div className="muted small">{t('Notification Only')}</div>}</div> },
    { label: t('In use'), render: (r) => <label className="tick-box"><input type="checkbox" className="tick" aria-label={t('Use {name}', { name: typeName(r.id) })} checked={f.values['modules.' + r.k]} onChange={(e) => f.set({ ['modules.' + r.k]: e.target.checked })} /></label> },
    { label: t('Number prefix'), render: (r) => <div style={{ width: 90 }}>{cell('prefix.' + r.k, t('Number prefix of {name}', { name: typeName(r.id) }))}</div> },
    { label: t('Usable after the expected time (minutes)'), render: (r) => <div style={{ width: 110 }}>{cell('pass.late_minutes.' + r.k, t('Minutes for {name}', { name: typeName(r.id) }), true)}</div> },
    { label: t('Extra required fields'), render: (r) => <Button onClick={() => setEdit(r.id)}>{need.filter((x) => x.startsWith(r.id + '.')).length || t('None')}</Button> }]} />
    {edit && <Modal title={t('Required fields of {name}', { name: typeName(edit) })} onClose={() => setEdit(null)}><div className="stack"><p>{t('These can be left empty unless you tick them.')}</p>
      <MultiCheck label={t('Required')} options={optional.map((x) => [`${edit}.${x.key}`, t(x.label)])} value={need} onChange={(v) => f.set({ 'fields.required': v })} /><div className="actions"><Button variant="primary" onClick={() => setEdit(null)}>{t('Done')}</Button></div></div></Modal>}</>;
}
/** Who is informed of a guardroom record. Without rules it is the department's manager and HR. */
function Rules({ f }: { f: Form }) {
  const gates = useData<any[]>('/gates'), departments = useData<any[]>('/departments'), reasons = useData<any[]>('/reasons'), roles = useData<any[]>('/roles'), people = useData<any[]>('/workflows/approvers');
  const rules: any[] = f.values['guardroom.rules'], set = (i: number, p: object) => f.set({ 'guardroom.rules': rules.map((r, j) => (i === j ? { ...r, ...p } : r)) });
  const pick = (i: number, k: string, label: string, all: string, list: any[]) => <Select label={label} empty={all} options={list.map((x) => [x.id, local(x)])} value={rules[i][k] ?? ''} onChange={(e) => set(i, { [k]: Number(e.target.value) || null })} />;
  return <div className="stack full"><div><h3>{t('Who is informed of guardroom records')}</h3><p className="muted small">{t('Without a rule, the department manager and HR are informed.')}</p></div>
    {rules.map((r, i) => <fieldset key={i} className="item"><legend>{t('Rule {n}', { n: i + 1 })}</legend><div className="grid2">{pick(i, 'departmentId', t('Department'), t('All departments'), departments.data ?? [])}{pick(i, 'gateId', t('Gate'), t('All gates'), gates.data ?? [])}{pick(i, 'reasonId', t('Reason'), t('All reasons'), (reasons.data ?? []).filter((x) => x.passType === 'TEMPORARY_GUARDROOM'))}</div>
      <div className="row"><Checkbox label={t("The department's executive")} checked={r.executive} onChange={(e) => set(i, { executive: e.target.checked })} /><Checkbox label={t("The department's manager")} checked={r.manager} onChange={(e) => set(i, { manager: e.target.checked })} /></div>
      {roles.data && <MultiCheck label={t('Roles')} options={roles.data.map((x) => [x.id, t(x.name)])} value={r.roleIds} onChange={(roleIds) => set(i, { roleIds })} />}
      {people.data && <MultiCheck label={t('People')} options={people.data.map((x) => [x.id, x.displayName])} value={r.userIds} onChange={(userIds) => set(i, { userIds })} />}
      <div><Button variant="plain" onClick={() => f.set({ 'guardroom.rules': rules.filter((_, j) => j !== i) })}>{t('Remove rule')}</Button></div></fieldset>)}
    <div><Button icon="plus" onClick={() => f.set({ 'guardroom.rules': [...rules, { departmentId: null, gateId: null, reasonId: null, executive: false, manager: true, roleIds: [], userIds: [] }] })}>{t('Add rule')}</Button></div></div>;
}
function Logo() {
  const { settings, refresh, toast } = useSession(), input = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false);
  const send = async (file?: File) => { if (!file) return; setBusy(true); try { await request('PUT', '/branding/logo', file.type === 'image/png' ? file : await jpeg(file, 600)); await refresh(); toast(say('Logo saved.')); } catch (e) { toast((e as Error).message, 'bad'); } setBusy(false); };
  return <div className="field"><span className="lbl">{t('Logo')}</span><div className="row"><img className="logo-preview" src={`/api/v1/branding/logo?v=${settings.logo ?? 0}`} alt={t('Current logo')} /><input ref={input} type="file" className="sr" tabIndex={-1} aria-label={t('Choose a logo')} accept="image/png,image/jpeg,image/webp" onChange={(e) => { void send(e.target.files?.[0]); e.target.value = ''; }} /><Button busy={busy} onClick={() => input.current?.click()}>{t('Change logo')}</Button></div></div>;
}

/** All sections share one form, so a search can show settings of different sections together. */
function General({ section, q, initial, version, reload }: { section: string; q: string; initial: Record<string, any>; version: number; reload: () => void }) {
  const { toast, refresh, can } = useSession(), f = useForm<Record<string, any>>({ ...initial, reason: '' });
  const value = (k: string) => (typeof initial[k] === 'number' && f.values[k] !== '' ? Number(f.values[k]) : f.values[k]);
  const changed = Object.keys(initial).filter((k) => JSON.stringify(value(k)) !== JSON.stringify(initial[k]));
  const unsaved = changed.length > 0;
  useEffect(() => { if (!unsaved) return; const on = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener('beforeunload', on); return () => window.removeEventListener('beforeunload', on); }, [unsaved]);
  const hit = (s: Section) => s.items.filter(([, l, h]) => [t(l), h && t(h), t(s.label)].some((x) => x?.toLowerCase().includes(q.toLowerCase())));
  const shown = q ? SECTIONS.map((s) => [s, hit(s)] as const).filter(([, i]) => i.length) : SECTIONS.filter((s) => s.key === section).map((s) => [s, s.items] as const);
  return <form className="stack" onSubmit={f.submit(async (v) => {
    await api.put('/settings', { version, reason: v.reason, values: Object.fromEntries(changed.map((k) => [k, value(k)])) });
    toast(say('Settings saved.')); setTimeout(refresh, 400); reload();
  })}>
    {!shown.length && <Panel><Empty>{t('No setting matches.')}</Empty></Panel>}
    {shown.map(([s, items]) => <Panel key={s.key} title={t(s.label)} action={<span className="row">{s.links?.filter(([, , p]) => can(...p)).map(([href, l]) => <Link key={href} href={href}>{t(l)}</Link>)}</span>}><div className="body stack">
      {!q && <p className="muted">{t(s.about)}</p>}{!q && s.key === 'types' && <Types f={f} />}
      <div className="grid2">{items.map((i) => <Setting key={i[0]} f={f} initial={initial} item={i} />)}{!q && s.key === 'organisation' && <Logo />}{!q && s.key === 'gate' && <Rules f={f} />}</div></div></Panel>)}
    <Alert>{f.message && <>{f.message}{Object.keys(f.errors).length > 0 && <ul>{Object.entries(f.errors).map(([k, m]) => <li key={k}>{t(SECTIONS.flatMap((s) => s.items).find(([x]) => k.endsWith(x))?.[1] ?? 'Gate pass types')}: {m}</li>)}</ul>}</>}</Alert>
    {unsaved && <div className="actions sticky savebar"><strong className="grow">{t('{n} unsaved changes', { n: changed.length })}</strong><div className="why"><Input hideLabel label={t('Reason for the change')} placeholder={t('Reason for the change (optional)')} maxLength={300} {...f.bind('reason')} /></div><Button onClick={() => f.set(initial)}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={f.busy}>{t('Save settings')}</Button></div>}</form>;
}
function GeneralData(p: { section: string; q: string }) { const d = useData('/settings'); return <Loaded of={d}>{d.data && <General key={d.data.version} {...p} initial={d.data.values} version={d.data.version} reload={d.reload} />}</Loaded>; }

function TemplateForm({ tpl, onClose, onSaved }: { tpl: any; onClose: () => void; onSaved: () => void }) {
  const f = useForm<Record<string, any>>(tpl);
  return <Modal title={words(tpl.eventType)} onClose={onClose}><form className="stack" onSubmit={f.submit(async (v) => { await api.put(`/notifications/templates/${tpl.eventType}`, v); onSaved(); })}>
    <Input label={t('Title')} required {...f.bind('title')} /><Input label={t('Title in Sinhala')} lang="si" required {...f.bind('titleSi')} /><Textarea label={t('Message')} required hint={t('Words in {braces} are filled in automatically')} {...f.bind('body')} /><Textarea label={t('Message in Sinhala')} lang="si" required {...f.bind('bodySi')} /><Checkbox label={t('Send by email unless the user turns it off')} {...f.check('emailEnabled')} /><Alert>{f.message}</Alert><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
function Templates() {
  const d = useData<any[]>('/notifications/templates'), [form, setForm] = useState<any>(null);
  return <Loaded of={d}><Table caption={t('Notification templates')} rows={(d.data ?? []) as any[]} columns={[{ label: t('Event'), render: (r) => words(r.eventType) }, { label: t('Title'), render: (r) => r.title }, { label: t('Email'), render: (r) => (r.emailEnabled ? t('On') : t('Off')) }, { label: '', render: (r) => <Button onClick={() => setForm(r)}>{t('Edit')}</Button> }]} />
    {form && <TemplateForm tpl={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); d.reload(); }} />}</Loaded>;
}
function Health() {
  const { can, toast } = useSession(), d = useData<Json<HealthAnswer>>('/health'), h = d.data, [sending, setSending] = useState(false);
  const test = async () => { setSending(true); await api.post('/settings/test-email').then((r) => toast(say('Test email sent to {sentTo}.', { sentTo: r.sentTo })), (e) => toast(e.message, 'bad')); setSending(false); };
  return <Loaded of={d}>{h && <div className="body stack"><Facts items={[[t('Database response'), t('{databaseMs} ms', { databaseMs: h.databaseMs })], [t('Database size'), t('{v} MB', { v: (h.databaseBytes / 1048576).toFixed(1) })], [t('Database connections'), h.dbConnections], [t('API memory'), t('{memoryMb} MB', { memoryMb: h.memoryMb })], [t('API running for'), t('{v} h {v2} min', { v: Math.floor(h.uptimeSeconds / 3600), v2: Math.floor((h.uptimeSeconds % 3600) / 60) })],
    [t('Live screens connected'), h.liveClients], [t('Events waiting'), h.queuedEvents], [t('Failed emails'), h.failedDeliveries], [t('Audit records not yet sealed'), h.unsealedAudit], [t('Email'), h.emailConfigured ? t('Configured') : t('Not configured')],
      [t('Virus scanner'), h.virusScanner ? t('Configured') : t('Not configured')], [t('Messages on devices'), h.pushConfigured ? t('Configured') : t('Not configured')], [t('Files not scanned yet'), h.notScanned], [t('Files in quarantine'), h.quarantined],
      [t('Last checked backup'), h.lastBackupAt ? dateTime(h.lastBackupAt) : t('None recorded')],
      [t('Audit chain'), h.auditCheck ? `${h.auditCheck.ok ? t('Intact') : t('Broken')} (${dateTime(h.auditCheck.at)})` : t('Not checked yet')]]} />
    {h.backupLate && <Alert tone="warn">{t('No checked backup in the last 26 hours. Run the backup and check that it finishes.')}</Alert>}
    {h.auditCheck && !h.auditCheck.ok && <Alert tone="bad">{t('The audit chain is broken. Records may have been changed outside the system. Report it to IT security now.')}</Alert>}{h.failures.length > 0 && <Table caption={t('Email problems')} rows={h.failures as any[]} columns={[{ label: t('Email'), render: (r) => r.title }, { label: t('Status'), render: (r) => words(r.status) }, { label: t('Attempts'), render: (r) => r.attempts }, { label: t('Last error'), render: (r) => r.lastError }]} />}
    {h.quarantined > 0 && <Quarantine onDone={d.reload} />}
    <div className="row"><Button onClick={d.reload}>{t('Refresh')}</Button>{can('settings.manage') && <Button busy={sending} onClick={test}>{t('Send me a test email')}</Button>}</div></div>}</Loaded>;
}
/** Files in which the scanner found something. They stay closed until an administrator deletes them. */
function Quarantine({ onDone }: { onDone: () => void }) {
  const { can, toast } = useSession(), d = useData<Json<QuarantinedFile>[]>('/quarantine'), [drop, setDrop] = useState<Json<QuarantinedFile> | null>(null);
  return <><Alert tone="bad">{t('The virus scanner found a problem in stored files. Nobody can open them.')}</Alert><Loaded of={d}><Table caption={t('Files in quarantine')} rows={d.data ?? []} columns={[{ label: t('File'), render: (r) => r.filename }, { label: t('Pass no.'), render: (r) => r.passNo },
    { label: t('Found'), render: (r) => <span translate="no">{r.virus}</span> }, { label: t('Time'), render: (r) => dateTime(r.foundAt) }, { label: '', render: (r) => can('settings.manage') ? <Button onClick={() => setDrop(r)}>{t('Delete')}</Button> : null }]} /></Loaded>
    {drop && <Confirm title={t('Delete this file for good?')} text={drop.filename} label={t('Delete')} onClose={() => setDrop(null)} onConfirm={async () => { await api.del(`/quarantine/${drop.id}`); toast(say('File deleted.')); d.reload(); onDone(); }} />}</>;
}
export function Settings() {
  const { can } = useSession(), [q, setQ] = useState('');
  const more: [string, string, IconName, boolean, ReactNode][] = [['templates', t('Notification texts'), 'bell', can('settings.manage'), <Templates key="t" />], ['retention', t('Data retention'), 'clock', can('retention.manage'), <Retention key="r" />], ['health', t('System health'), 'chart', can('system.health'), <Health key="h" />], ['transfer', t('Export, import and history'), 'log', can('settings.manage'), <Transfer key="x" />]];
  const all = [...(can('settings.manage') ? SECTIONS.map((s) => [s.key, t(s.label), s.icon] as const) : []), ...more.filter((m) => m[3])];
  const [tab, setTab] = useState<string>(all[0]?.[0]), other = more.find(([k]) => k === tab), searching = q.length > 1;
  return <><PageHead title={t('Settings')}>{can('settings.manage') && <div style={{ width: 'min(280px, 100%)' }}><Input hideLabel type="search" label={t('Search settings')} placeholder={t('Search settings')} value={q} onChange={(e) => setQ(e.target.value)} /></div>}</PageHead>
    <div className="settings"><nav className="panel side-tabs" aria-label={t('Settings')}>{all.map(([k, l, icon]) => <button key={k} type="button" aria-current={!searching && k === tab ? 'page' : undefined} onClick={() => { setTab(k); setQ(''); }}><Icon name={icon} />{l}</button>)}</nav>
      <div style={{ minWidth: 0 }}>{can('settings.manage') && <div hidden={!searching && !!other}><GeneralData section={tab} q={searching ? q : ''} /></div>}{!searching && other && <Panel title={other[1]}>{other[4]}</Panel>}</div></div></>;
}

const CATEGORIES: [NotificationCategory | 'all', string][] = [['all', mark('All')], ['approvals', mark('Requests and approvals')], ['returns', mark('Returns and overdue')], ['gate', mark('Gate and visitors')], ['security', mark('Security and accounts')]];
/** Settings move between servers as a file without secrets. Every change, typed or imported, is listed with its reason. */
function Transfer() {
  const { toast } = useSession(), [page, setPage] = useState(1), h = useData<any[]>(`/settings/history?page=${page}`), [file, setFile] = useState<any>(null), [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const download = async () => {
    const data = await api.get('/settings/export'), url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: `gpms-settings-${new Date().toISOString().slice(0, 10)}.json` }).click();
    URL.revokeObjectURL(url);
  };
  const read = async (f: File | undefined) => { setError(''); setFile(null); if (!f) return; try { const x = JSON.parse(await f.text()); if (x.format !== 'gpms-settings-1') throw new Error(); setFile(x); } catch { setError(say('This is not a GPMS settings file.')); } };
  const apply = async () => {
    setBusy(true); setError('');
    try { const { version } = await api.get('/settings'), r = await api.post('/settings/import', { version, reason, file }); toast(say('{n} settings changed.', { n: r.changed.length })); setFile(null); setReason(''); h.reload(); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  return <div className="body stack">
    <p className="muted">{t('The file holds no passwords or keys; those stay in the server environment. The logo is not included.')}</p>
    <div className="row"><Button icon="log" onClick={() => void download().catch((e) => toast(e.message, 'bad'))}>{t('Export settings')}</Button></div>
    <label className="field"><span className="lbl">{t('Import a settings file')}</span><input type="file" accept="application/json,.json" onChange={(e) => void read(e.target.files?.[0])} /></label>
    {file && <><Alert tone="warn">{t('Exported {at}. Every value is checked again before it is saved.', { at: dateTime(file.exportedAt) })}</Alert>
      <Input label={t('Reason')} required minLength={5} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="row"><Button variant="primary" busy={busy} disabled={reason.trim().length < 5} onClick={() => void apply()}>{t('Apply settings')}</Button></div></>}
    <Alert>{error}</Alert>
    <h3>{t('Change history')}</h3>
    <Loaded of={h}><Table caption={t('Change history')} empty={t('No changes yet.')} rows={h.data ?? []} columns={[{ label: t('Time'), render: (r) => dateTime(r.createdAt) }, { label: t('By'), render: (r) => r.actorName },
      { label: t('Changed'), render: (r) => <span className="wrap">{Object.keys(r.after ?? {}).filter((k) => k !== 'reason').join(', ')}</span> }, { label: t('Reason'), render: (r) => r.after?.reason ?? '' }]} /><Pager meta={h.meta} onPage={setPage} /></Loaded>
  </div>;
}

export function Notifications() {
  const [page, setPage] = useState(1), [category, setCategory] = useState<NotificationCategory | 'all'>('all'), [unread, setUnread] = useState(false), [q, setQ] = useState(''), [find, setFind] = useState('');
  useEffect(() => { const timer = setTimeout(() => { setFind(q.trim()); setPage(1); }, 300); return () => clearTimeout(timer); }, [q]);
  const query = new URLSearchParams(Object.entries({ page: String(page), category: category === 'all' ? '' : category, unread: unread ? '1' : '', q: find }).filter(([, v]) => v));
  const d = useData<any[]>(`/notifications?${query}`, ['notifications']);
  return <><PageHead title={t('Notifications')}><Button onClick={() => api.post('/notifications/read', {}).then(d.reload)}>{t('Mark all read')}</Button><ClearNotifications of={d} /></PageHead>
    <Panel><Tabs label={t('Notifications')} value={category} onChange={(c) => { setCategory(c); setPage(1); }} items={CATEGORIES.map(([k, l]) => [k, t(l)])} />
      <div className="filters"><Input label={t('Search')} icon="search" type="search" maxLength={100} value={q} onChange={(e) => setQ(e.target.value)} /><Checkbox label={t('Only unread')} checked={unread} onChange={(e) => { setUnread(e.target.checked); setPage(1); }} /></div>
      <Loaded of={d}><NotificationList of={d} /><Pager meta={d.meta} onPage={setPage} /></Loaded></Panel></>;
}
