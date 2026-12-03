'use client';
import { useState } from 'react';
import { Alert, Badge, Button, Confirm, FormActions, Input, Loaded, Modal, PageHead, Pager, Panel, Select, Table, Textarea } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api, qs } from '@/services/api';
import { local, say, t } from '@/i18n';
import { dateTime, num, words } from '@/utils/format';

export function IncidentForm({ passNo = '', gateId = null, onClose }: { passNo?: string; gateId?: number | null; onClose: () => void }) {
  const { toast } = useSession(), gates = useData<any[]>('/gates');
  const f = useForm<Record<string, any>>({ title: '', description: '', severity: 'MEDIUM', gateId: gateId ?? '', passNo });
  return <Modal title={t('Report a security incident')} onClose={onClose}><form className="grid2" onSubmit={f.submit(async (v) => { await api.post('/incidents', { ...v, gateId: num(v.gateId), passNo: v.passNo || null }); toast(say('Incident reported.')); onClose(); })}>
    <Input label={t('Title')} wide required minLength={3} maxLength={150} {...f.bind('title')} />
    <Select label={t('Severity')} options={[['LOW', t('Low')], ['MEDIUM', t('Medium')], ['HIGH', t('High')]]} {...f.bind('severity')} />
    <Select label={t('Gate')} empty={t('Not at a gate')} options={(gates.data ?? []).map((g) => [g.id, local(g)])} {...f.bind('gateId')} />
    <Input label={t('Gate pass number')} required={false} {...f.bind('passNo')} />
    <Textarea label={t('What happened')} wide required minLength={3} maxLength={2000} {...f.bind('description')} />
    <div className="full"><Alert>{f.message}</Alert></div><FormActions busy={f.busy} onCancel={onClose} label={t('Report incident')} />
  </form></Modal>;
}

export function Incidents() {
  const { can, toast } = useSession();
  const [q, setQ] = useState<Record<string, any>>({ status: 'OPEN', page: 1 });
  const [add, setAdd] = useState(false), [resolve, setResolve] = useState<any>(null);
  const d = useData<any[]>('/incidents' + qs(q), ['incidents']);
  return <><PageHead title={t('Security incidents')}>{can('incident.report') && <Button variant="primary" icon="plus" onClick={() => setAdd(true)}>{t('Report incident')}</Button>}</PageHead>
    <Panel><div className="filters"><Select label={t('Status')} empty={t('All')} options={[['OPEN', t('Open')], ['RESOLVED', t('Resolved')]]} value={q.status} onChange={(e) => setQ({ status: e.target.value, page: 1 })} /></div>
      <Loaded of={d}><Table caption={t('Incidents')} empty={t('No incidents.')} busy={d.loading} rows={d.data ?? []} columns={[
        { label: t('Severity'), render: (r) => <Badge tone={r.severity === 'HIGH' ? 'bad' : r.severity === 'MEDIUM' ? 'warn' : ''}>{words(r.severity)}</Badge> },
        { label: t('Incident'), render: (r) => <div className="wrap"><strong>{r.title}</strong><div>{r.description}</div>{r.resolution && <div className="muted small">{t('Resolved by {resolverName}: {resolution}', { resolverName: r.resolverName, resolution: r.resolution })}</div>}</div> },
        { label: t('Where'), render: (r) => [r.gateName, r.passNo].filter(Boolean).join(', ') }, { label: t('Reported'), render: (r) => <div>{r.reporterName}<div className="muted small">{dateTime(r.createdAt)}</div></div> },
        { label: '', render: (r) => r.status === 'OPEN' && can('incident.manage') ? <Button onClick={() => setResolve(r)}>{t('Resolve')}</Button> : null },
      ]} /><Pager meta={d.meta} onPage={(page) => setQ({ ...q, page })} /></Loaded></Panel>
    {add && <IncidentForm onClose={() => { setAdd(false); d.reload(); }} />}
    {resolve && <Confirm title={t('Resolve incident')} text={resolve.title} reason={t('What was done')} label={t('Resolve')} onClose={() => setResolve(null)} onConfirm={async (resolution) => { await api.post(`/incidents/${resolve.id}/resolve`, { resolution }); toast(say('Incident resolved.')); d.reload(); }} />}</>;
}
