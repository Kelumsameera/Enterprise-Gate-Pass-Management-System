'use client';
// People who asked for an account. HR and administrators check who they are, then decide.
import { useState } from 'react';
import { ActionForm } from '@/components/action-form';
import { Alert, Button, EmployeePicker, Facts, FormActions, Input, Loaded, Modal, MultiCheck, PageHead, Pager, Panel, Table, Tabs } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { say, t } from '@/i18n';
import { useSession } from '@/providers/session';
import { api, qs } from '@/services/api';
import { dateTime, num } from '@/utils/format';
import { WorkflowSelect } from './workflows';

function Approve({ r, onClose, onSaved }: { r: any; onClose: () => void; onSaved: () => void }) {
  const { can } = useSession(), roles = useData<any[]>(can('user.manage') ? '/roles' : null);
  const f = useForm<Record<string, any>>({ employeeId: r.hasAccount ? null : r.employeeId, username: r.employeeNo, roleIds: null, workflowId: '' });
  const basic = roles.data?.find((x) => x.key === 'EMPLOYEE')?.id, chosen: number[] = f.values.roleIds ?? (basic ? [basic] : []);
  return <Modal title={t('Approve {name}', { name: r.fullName })} onClose={onClose}><form className="stack" onSubmit={f.submit(async (v) => { await api.post(`/registrations/${r.id}/approve`, { ...v, employeeId: v.employeeId ?? 0, roleIds: chosen, workflowId: num(v.workflowId) }); onSaved(); })}>
    <Facts items={[[t('Request number'), <strong key="n" className="num">{r.reference}</strong>], [t('Full name'), r.fullName], [t('Employee number'), r.employeeNo], [t('Phone'), r.phone], [t('Email'), r.email], [t('Company record'), r.recordName && [r.recordName, r.departmentName].filter(Boolean).join(', ')]]} />
    <Alert tone="info">{t('Make sure it is really this person: ask them for the request number.')}</Alert>
    {r.hasAccount ? <Alert tone="warn">{t('This employee already has an account.')}</Alert> : !r.recordName && <Alert tone="warn">{t('No employee has this number. Add the employee first, or choose the right record.')}</Alert>}
    <EmployeePicker label={t('Employee record')} required value={f.values.employeeId} error={f.errors.employeeId} onChange={(employeeId) => f.set({ employeeId })} />
    <p className="muted small">{t('The phone number and email are added to the employee record if it has none.')}</p>
    {can('employee.manage') && <WorkflowSelect empty={t('As on the employee record')} {...f.bind('workflowId')} />}
    <Input label={t('Username')} required autoComplete="off" {...f.bind('username')} />
    {roles.data && <MultiCheck label={t('Roles')} options={roles.data.map((x) => [x.id, t(x.name)])} value={chosen} onChange={(roleIds) => f.set({ roleIds })} />}
    <Alert>{f.message}</Alert><FormActions busy={f.busy} onCancel={onClose} label={t('Approve')} /></form></Modal>;
}
export function Registrations() {
  const { toast } = useSession(), [status, setStatus] = useState('PENDING'), [page, setPage] = useState(1), d = useData<any[]>('/registrations' + qs({ status, page }), ['notifications']);
  const [approve, setApprove] = useState<any>(null), [reject, setReject] = useState<any>(null), waiting = status === 'PENDING';
  const done = (text: string) => { setApprove(null); setReject(null); toast(text); d.reload(); };
  return <><PageHead title={t('New accounts')} /><Panel><Tabs label={t('New accounts')} value={status} onChange={(s) => { setPage(1); setStatus(s); }} items={[['PENDING', t('Waiting')], ['APPROVED', t('Approved')], ['REJECTED', t('Rejected')]]} />
    <Loaded of={d}><Table caption={t('New accounts')} busy={d.loading} rows={d.data ?? []} empty={waiting ? t('Nobody is waiting for an account.') : t('Nothing here yet.')} columns={[
      { label: t('Name'), render: (r) => <div>{r.fullName}<div className="muted small">{r.employeeNo}{r.email && `, ${r.email}`}</div></div> }, { label: t('Phone'), render: (r) => r.phone }, { label: t('Request number'), render: (r) => <span className="num">{r.reference}</span> }, { label: t('Asked on'), render: (r) => dateTime(r.createdAt) },
      waiting ? { label: '', render: (r) => <div className="row"><Button variant="primary" onClick={() => setApprove(r)}>{t('Approve')}</Button><Button onClick={() => setReject(r)}>{t('Reject')}</Button></div> }
        : { label: t('Decided by'), render: (r) => <div>{r.decidedByName}<div className="muted small">{r.reason ?? dateTime(r.decidedAt)}</div></div> }]} /><Pager meta={d.meta} onPage={setPage} /></Loaded></Panel>
    {approve && <Approve r={approve} onClose={() => setApprove(null)} onSaved={() => done(say('{name} can sign in now.', { name: approve.fullName }))} />}
    {reject && <ActionForm a={{ title: t('Reject {name}?', { name: reject.fullName }), label: t('Reject'), danger: true, post: `/registrations/${reject.id}/reject`, fields: [{ key: 'reason', label: t('Reason'), kind: 'area' }], done: say('Request rejected.') }} onClose={() => setReject(null)} onDone={done} />}</>;
}
