'use client';
// How many employee gate passes each person in a department may take.
import { useState } from 'react';
import { Alert, Button, FormActions, Input, Loaded, Modal, PageHead, Panel, Table } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { local, mark, say, t } from '@/i18n';
import { useSession } from '@/providers/session';
import { api } from '@/services/api';
import { num } from '@/utils/format';

const PERIODS = [['week', mark('Each week')], ['month', mark('Each month')], ['year', mark('Each year')]] as const;

function LimitForm({ d, onClose, onSaved }: { d: any; onClose: () => void; onSaved: () => void }) {
  const f = useForm<Record<string, any>>({ week: d.week ?? '', month: d.month ?? '', year: d.year ?? '' });
  return <Modal title={t('Gate pass limit: {name}', { name: local(d) })} onClose={onClose}><form className="stack" onSubmit={f.submit(async (v) => { await api.put(`/limits/${d.id}`, { week: num(v.week), month: num(v.month), year: num(v.year) }); onSaved(); })}>
    <p>{t('How many employee gate passes may one person take? Leave a box empty for no limit. Other departments do not change.')}</p>
    <div className="grid2 tight">{PERIODS.map(([k, l]) => <Input key={k} label={t(l)} type="number" min="0" max="999" step="1" inputMode="numeric" required={false} {...f.bind(k)} />)}</div>
    <Alert>{f.message}</Alert><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
export function Limits() {
  const { toast } = useSession(), d = useData<any[]>('/limits'), [form, setForm] = useState<any>(null);
  return <><PageHead title={t('Gate pass limits')} /><Panel><Loaded of={d}><Table caption={t('Gate pass limits')} rows={d.data ?? []} empty={t('No departments yet.')} columns={[
    { label: t('Department'), render: (r) => local(r) }, ...PERIODS.map(([k, l]) => ({ label: t(l), right: true, render: (r: any) => r[k] ?? <span className="muted">{t('No limit')}</span> })),
    { label: '', render: (r) => <Button onClick={() => setForm(r)}>{t('Change')}</Button> }]} /></Loaded></Panel>
    {form && <LimitForm d={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); toast(say('Limit saved.')); d.reload(); }} />}</>;
}

const USED = { week: mark('This week: {used} of {limit} gate passes used'), month: mark('This month: {used} of {limit} gate passes used'), year: mark('This year: {used} of {limit} gate passes used') };
/** Shown while someone fills in a request, so a full limit is no surprise. */
export function Allowance({ employeeId, at }: { employeeId: number | null; at: string | null }) {
  const d = useData<any[]>(employeeId && at ? `/limits/usage?employeeId=${employeeId}&at=${encodeURIComponent(at)}` : null);
  if (!d.data?.length) return null;
  return <Alert tone={d.data.some((x) => x.used >= x.limit) ? 'warn' : 'info'}>{d.data.map((x) => <div key={x.period}>{t(USED[x.period as keyof typeof USED], x)}</div>)}</Alert>;
}
