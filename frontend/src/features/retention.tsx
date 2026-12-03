'use client';
import { useState } from 'react';
import { Alert, Badge, Button, Checkbox, Confirm, FormActions, Input, Loaded, Modal, Table, Textarea } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api } from '@/services/api';
import { say, t } from '@/i18n';
import { dateTime, num } from '@/utils/format';

function PolicyForm({ p, onClose, onSaved }: { p: any; onClose: () => void; onSaved: () => void }) {
  const f = useForm<Record<string, any>>({ keepDays: p.keepDays ?? '', archive: p.archive, enabled: p.enabled, approvalRef: p.approvalRef ?? '' });
  return <Modal title={t(p.label)} onClose={onClose}><form className="stack" onSubmit={f.submit(async (v) => { await api.put(`/retention/${p.category}`, { ...v, keepDays: num(v.keepDays) }); onSaved(); })}>
    <Input label={t('Keep for (days)')} type="number" min="30" required={f.values.enabled} hint={t('Leave empty to keep forever')} {...f.bind('keepDays')} />
    <Checkbox label={t('Save a copy in the archive before removing')} {...f.check('archive')} />
    <Checkbox label={t('Approved: allow removal')} hint={t('Records are removed only when IT also runs the cleanup command')} {...f.check('enabled')} />
    <Textarea label={t('Approval')} required={f.values.enabled} hint={t('Who approved this, when, and where it is recorded')} {...f.bind('approvalRef')} />
    <Alert>{f.message}</Alert><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
function HoldForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const f = useForm({ passNo: '', reason: '' });
  return <Modal title={t('Add legal hold')} onClose={onClose}><form className="stack" onSubmit={f.submit(async (v) => { await api.post('/legal-holds', v); onSaved(); })}>
    <Input label={t('Gate pass number')} required={false} hint={t('Leave empty to protect all records')} {...f.bind('passNo')} /><Textarea label={t('Reason')} required {...f.bind('reason')} />
    <Alert>{f.message}</Alert><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
export function Retention() {
  const { toast } = useSession(), d = useData<any[]>('/retention'), h = useData<any[]>('/legal-holds');
  const [edit, setEdit] = useState<any>(null), [hold, setHold] = useState(false), [release, setRelease] = useState<any>(null);
  const saved = (m: string) => { setEdit(null); setHold(false); toast(m); d.reload(); h.reload(); };
  return <><div className="body"><Alert tone="info">{t('Nothing is removed until a policy is approved here and IT runs the cleanup command.')}</Alert></div>
    <Loaded of={d}><Table caption={t('Retention policies')} rows={(d.data ?? []) as any[]} columns={[{ label: t('Records'), render: (r) => t(r.label) }, { label: t('Keep'), render: (r) => (r.keepDays ? t('{keepDays} days', { keepDays: r.keepDays }) : t('Forever')) }, { label: t('Past the limit'), right: true, render: (r) => r.due ?? '-' },
      { label: t('Removal'), render: (r) => <Badge tone={r.enabled ? 'warn' : ''}>{r.enabled ? t('Approved') : t('Off')}</Badge> }, { label: '', render: (r) => <Button onClick={() => setEdit(r)}>{t('Edit')}</Button> }]} /></Loaded>
    <div className="filters"><Button icon="plus" onClick={() => setHold(true)}>{t('Add legal hold')}</Button></div>
    <Loaded of={h}><Table caption={t('Legal holds')} empty={t('No legal holds.')} rows={(h.data ?? []) as any[]} columns={[{ label: t('Protects'), render: (r) => r.passNo ?? t('All records') }, { label: t('Reason'), render: (r) => r.reason }, { label: t('Added'), render: (r) => `${r.createdByName}, ${dateTime(r.createdAt)}` }, { label: '', render: (r) => <Button onClick={() => setRelease(r)}>{t('Release')}</Button> }]} /></Loaded>
    {edit && <PolicyForm p={edit} onClose={() => setEdit(null)} onSaved={() => saved(say('Policy saved.'))} />}{hold && <HoldForm onClose={() => setHold(false)} onSaved={() => saved(say('Legal hold added.'))} />}
    {release && <Confirm title={t('Release this legal hold?')} text={t('Approved retention policies will apply to these records again.')} label={t('Release')} onClose={() => setRelease(null)} onConfirm={async () => { await api.post(`/legal-holds/${release.id}/release`); saved(say('Legal hold released.')); }} />}</>;
}
