'use client';
import { useState } from 'react';
import type { Json, ReportInfo, SavedItem } from '@shared/api';
import { PASS_STATUSES, PASS_TYPES } from '@shared/domain';
import { Bars } from '@/components/charts';
import { Button, DateInput, Input, Loaded, PageHead, Pager, Panel, Select, Table } from '@/components/ui';
import { useData } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api, download, qs } from '@/services/api';
import { local, mark, say, t } from '@/i18n';
import { SaveAs } from './saved';
import { dateTime, localDate, STATUS, typeName, words } from '@/utils/format';

const PERIODS = [['0', mark('Today')], ['6', mark('Last 7 days')], ['30', mark('Last 31 days')], ['month', mark('This month')], ['all', mark('All dates')], ['custom', mark('Custom')]] as const;
function range(p: string) {
  const to = localDate();
  if (p === 'all') return { from: '', to: '' };
  return { to, from: p === 'month' ? to.slice(0, 8) + '01' : localDate(new Date(Date.now() - Number(p) * 86_400_000)) };
}

export function Reports() {
  const { can, toast } = useSession();
  const list = useData<ReportInfo[]>('/reports'), departments = useData<any[]>('/departments'), gates = useData<any[]>('/gates');
  const [key, setKey] = useState('movements'), [period, setPeriod] = useState('6');
  const [q, setQ] = useState<Record<string, any>>(() => ({ page: 1, dir: 'desc', ...range('6') }));
  const kept = useData<Json<SavedItem>[]>('/saved?kind=REPORT'), [keptId, setKeptId] = useState(''), [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(''), [language, setLanguage] = useState('');
  const d = useData<any[]>(`/reports/${key}` + qs(q)), m = d.meta;
  const filters: string[] = list.data?.find((r) => r.key === key)?.filters ?? [];
  const set = (p: object) => { setKeptId(''); setQ({ ...q, page: 1, ...p }); };
  /** A saved "last 7 days" means the last 7 days of today, not of the day it was saved. */
  const open = (id: string) => { setKeptId(id); const x = kept.data?.find((y) => String(y.id) === id); if (!x) return; const { period: p = '6', ...rest } = x.data; setKey(x.type); setPeriod(p); setQ({ dir: 'desc', ...rest, page: 1, ...(p !== 'custom' && range(p)) }); };
  const forget = () => api.del(`/saved/${keptId}`).then(() => { setKeptId(''); kept.reload(); toast(say('Saved filters deleted.')); }, (e) => toast(e.message, 'bad'));
  const groups = [...new Set((list.data ?? []).map((r) => r.group as string))].map((g) => [g, list.data!.filter((r) => r.group === g).map((r) => [r.key, r.title] as [string, string])] as const);
  const save = async (format: string) => { setBusy(format); await download(`/reports/${key}` + qs({ ...q, page: '', format, language })).catch((e) => toast(e.message, 'bad')); setBusy(''); };
  return <><PageHead title={t('Reports')}>{can('report.export') && (['xlsx', 'pdf', 'csv'] as const).map((x) => <Button key={x} busy={busy === x} onClick={() => save(x)}>{{ xlsx: t('Excel'), pdf: 'PDF', csv: 'CSV' }[x]}</Button>)}<Button onClick={() => window.print()}>{t('Print')}</Button></PageHead>
    <div className="stack"><Panel><div className="filters">
      {!!kept.data?.length && <Select label={t('My saved filters')} empty={t('Choose')} options={kept.data.filter((x) => list.data?.some((r) => r.key === x.type)).map((x) => [x.id, x.name])} value={keptId} onChange={(e) => open(e.target.value)} />}
      <Select label={t('Report')} wide groups={groups} options={[]} value={key} onChange={(e) => { setKey(e.target.value); setKeptId(''); setQ({ page: 1, dir: 'desc', from: q.from, to: q.to }); }} />
      <Select label={t('Period')} options={PERIODS.map(([k, l]) => [k, t(l)])} value={period} onChange={(e) => { setPeriod(e.target.value); setKeptId(''); if (e.target.value !== 'custom') set(range(e.target.value)); }} />
      {period === 'custom' && <><DateInput kind="date" label={t('From')} value={q.from ?? ''} onChange={(e) => set({ from: e.target.value })} /><DateInput kind="date" label={t('To')} value={q.to ?? ''} onChange={(e) => set({ to: e.target.value })} /></>}
      {can('report.export') && <Select label={t('Language of the file')} empty={t('Usual')} options={[['en', 'English'], ['si', 'සිංහල'], ['both', t('Both')]]} value={language} onChange={(e) => setLanguage(e.target.value)} />}
      {filters.includes('type') && <Select label={t('Pass type')} empty={t('All')} options={PASS_TYPES.map((k) => [k, typeName(k)])} value={q.type ?? ''} onChange={(e) => set({ type: e.target.value })} />}
      {filters.includes('departmentId') && <Select label={t('Department')} empty={t('All')} options={(departments.data ?? []).map((x) => [x.id, local(x)])} value={q.departmentId ?? ''} onChange={(e) => set({ departmentId: e.target.value })} />}
      {filters.includes('gateId') && <Select label={t('Gate')} empty={t('All')} options={(gates.data ?? []).map((x) => [x.id, local(x)])} value={q.gateId ?? ''} onChange={(e) => set({ gateId: e.target.value })} />}
      {filters.includes('ownership') && <Select label={t('Vehicle Ownership Type')} empty={t('All')} options={[['COMPANY_VEHICLE', t('Company Vehicle')], ['HIRED_VEHICLE', t('Hired Vehicle')]]} value={q.ownership ?? ''} onChange={(e) => set({ ownership: e.target.value })} />}
      {filters.includes('vehicle') && <Input label={t('Vehicle Registration Number')} value={q.vehicle ?? ''} onChange={(e) => set({ vehicle: e.target.value })} />}
      {filters.includes('status') && <Select label={t('Status')} empty={t('All')} options={PASS_STATUSES.filter((s) => s !== 'DRAFT').map((s) => [s, t(STATUS[s][0])])} value={q.status ?? ''} onChange={(e) => set({ status: e.target.value })} />}
      {keptId ? <Button onClick={forget}>{t('Delete saved filters')}</Button> : <Button icon="plus" onClick={() => setNaming(true)}>{t('Save these filters')}</Button>}
    </div>
    {naming && <SaveAs kind="REPORT" type={key} data={{ ...q, period }} title={t('Save these filters')} label={t('Name')} done={say('Filters saved.')} onClose={() => setNaming(false)} onSaved={(id) => { kept.reload(); setKeptId(String(id)); }} />}
    <Loaded of={d}>{m?.columns && <>{m.sum?.value != null && <div className="total">{t('Total')}: {m.sum.label}<b className="num">{m.sum.value.toLocaleString('en')}</b></div>}<Table caption={m.title} busy={d.loading} rows={d.data ?? []} empty={t('No records for this period.')} sort={{ key: q.sort ?? m.sort, dir: q.dir }}
      onSort={(sort) => set({ sort, dir: (q.sort ?? m.sort) === sort && q.dir === 'desc' ? 'asc' : 'desc' })}
      columns={m.columns.map((c: any) => ({ label: c.label, sort: c.sort, right: c.kind === 'number', render: (r: any) => (c.kind === 'time' ? dateTime(r[c.key]) : c.kind === 'code' && r[c.key] ? words(r[c.key]) : r[c.key]) }))} /><Pager meta={m} onPage={(page) => setQ({ ...q, page })} /></>}</Loaded></Panel>
    {m?.chart && !!d.data?.length && <Panel title={m.title}><div className="body"><Bars rows={d.data} x={m.chart[0]} series={m.chart.slice(1).map((k: string) => ({ key: k, label: m.columns.find((c: any) => c.key === k).label }))} /></div></Panel>}</div></>;
}

export function AuditLog() {
  const { toast } = useSession();
  const [q, setQ] = useState<Record<string, any>>({ page: 1 }), d = useData<any[]>('/audit' + qs(q)), [busy, setBusy] = useState(false);
  const set = (p: object) => setQ({ ...q, page: 1, ...p });
  const check = async () => { setBusy(true); try { const r = await api.post('/audit/verify'); toast(r.ok ? say('{checked} records checked. No tampering found.', { checked: r.checked }) : say('Record {brokenAtLogId} does not match its seal. Treat this as a security incident.', { brokenAtLogId: r.brokenAtLogId }), r.ok ? 'ok' : 'bad'); } catch (e) { toast((e as Error).message, 'bad'); } setBusy(false); };
  const show = (v: any) => v && <details><summary>{t('View')}</summary><pre className="small wrap" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(v, null, 1)}</pre></details>;
  return <><PageHead title={t('Audit log')}><Button busy={busy} onClick={check}>{t('Check integrity')}</Button></PageHead><Panel><div className="filters">
    <Input label={t('Search')} type="search" wide placeholder={t('Action, user, record or request ID')} value={q.q ?? ''} onChange={(e) => set({ q: e.target.value })} /><DateInput kind="date" label={t('From')} value={q.from ?? ''} onChange={(e) => set({ from: e.target.value })} /><DateInput kind="date" label={t('To')} value={q.to ?? ''} onChange={(e) => set({ to: e.target.value })} /></div>
    <Loaded of={d}><Table caption={t('Audit log')} busy={d.loading} rows={d.data ?? []} columns={[{ label: t('Time'), render: (r) => dateTime(r.createdAt) }, { label: t('User'), render: (r) => r.actorName ?? t('System or unknown') }, { label: t('Action'), render: (r) => r.action }, { label: t('Record'), render: (r) => `${words(r.entityType)} ${r.entityId ?? ''}` },
      { label: t('Address'), render: (r) => r.ip }, { label: t('Before'), render: (r) => show(r.before) }, { label: t('After'), render: (r) => show(r.after) }]} /><Pager meta={d.meta} onPage={(page) => setQ({ ...q, page })} /></Loaded></Panel></>;
}
