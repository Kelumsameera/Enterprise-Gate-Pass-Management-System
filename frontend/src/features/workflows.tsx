'use client';
import { useState, type ComponentProps } from 'react';
import { APPROVAL_TYPES, PASS_TYPES } from '@shared/domain';
import { Alert, Badge, Button, Checkbox, Confirm, FormActions, Input, Loaded, Modal, PageHead, Panel, PassTypeLabel, Select, Table, Tabs } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api } from '@/services/api';
import { local, mark, say, t } from '@/i18n';
import { num, typeName } from '@/utils/format';

const KINDS = [['EXECUTIVE', mark("Employee's executive")], ['MANAGER', mark("Employee's manager")], ['HOST', mark('Visitor host')], ['ROLE', mark('Anyone with a role')], ['USER', mark('A named person')]] as const;
const blank = { name: '', nameSi: '', approverKind: 'MANAGER', roleId: '', userId: '', fallbackRoleId: '', remindAfterHours: 4, escalateAfterHours: '', escalationRoleId: '' };

/** The way of a request, as people will see it. */
function Preview({ steps, who }: { steps: any[]; who?: (s: any) => string }) {
  return <ol className="path"><li>{t('Request')}</li>{steps.map((s, i) => <li key={i} className="step">{local(s) || t('Step {v}', { v: i + 1 })}{who && <small>{who(s)}</small>}</li>)}<li className="end">{t('Pass issued')}</li></ol>;
}

/** Chooses the workflow for one employee's gate passes. */
export function WorkflowSelect(p: Omit<ComponentProps<typeof Select>, 'label' | 'options'>) {
  const d = useData<any[]>('/workflows/choices');
  return <Select label={t('Approval workflow')} options={(d.data ?? []).map((w) => [w.id, `${t(w.name)} (${w.steps.join(', ')})`])} {...p} />;
}

function WorkflowForm({ w, onClose, onSaved }: { w: any; onClose: () => void; onSaved: () => void }) {
  const roles = useData<any[]>('/roles'), users = useData<any[]>('/workflows/approvers'), departments = useData<any[]>('/departments');
  const f = useForm<Record<string, any>>({ name: '', passType: 'EMPLOYEE', departmentId: '', steps: [blank], ...w });
  const steps: any[] = f.values.steps, roleOptions = (roles.data ?? []).map((r) => [r.id, t(r.name)] as const);
  const who = (s: any) => s.approverKind === 'ROLE' ? roleOptions.find(([k]) => k === Number(s.roleId))?.[1] ?? t('Choose a role') : s.approverKind === 'USER' ? users.data?.find((u) => u.id === Number(s.userId))?.displayName ?? t('Choose a person') : t(KINDS.find(([k]) => k === s.approverKind)![1]);
  const set = (i: number, patch: object) => f.set({ steps: steps.map((s, j) => (i === j ? { ...s, ...patch } : s)) });
  return <Modal wide title={w.id ? t('Edit workflow') : w.forEmployees ? t('Add workflow for chosen employees') : t('Add department workflow')} onClose={onClose}><form className="stack" onSubmit={f.submit(async (v) => {
    const n = (s: any) => Object.fromEntries(Object.entries(s).map(([k, x]) => [k, k === 'name' || k === 'nameSi' || k === 'approverKind' ? x : num(x)]));
    await api.post('/workflows', { ...v, departmentId: num(v.departmentId), steps: steps.map(n) }); onSaved();
  })}>
    <Alert tone="info">{t('Saving creates a new version. Requests already submitted keep the steps they started with.')}</Alert>
    {(w.forEmployees || w.choiceId) && <p>{t('It applies to the gate passes of employees who have it on their employee record.')}</p>}
    <div className="grid2"><Input label={t('Name')} required {...f.bind('name')} />{!w.id && !w.forEmployees && <><Select label={t('Pass type')} options={APPROVAL_TYPES.map((k) => [k, typeName(k)])} {...f.bind('passType')} /><Select label={t('Department')} required empty={t('Choose')} options={(departments.data ?? []).map((d) => [d.id, local(d)])} {...f.bind('departmentId')} /></>}</div>
    {steps.map((s, i) => { const bind = (k: string) => ({ value: s[k] ?? '', error: f.errors[`steps.${i}.${k}`], onChange: (e: any) => set(i, { [k]: e.target.value }) }); return <fieldset key={i} className="panel body" style={{ margin: 0 }}><legend><strong>{t('Step {v}', { v: i + 1 })}</strong></legend><div className="grid2">
      <Input label={t('Step name')} required {...bind('name')} /><Input label={t('Step name in Sinhala')} lang="si" {...bind('nameSi')} /><Select label={t('Approver')} options={KINDS.filter(([k]) => k !== 'HOST' || f.values.passType === 'VISITOR').map(([k, l]) => [k, t(l)])} {...bind('approverKind')} />
      {s.approverKind === 'ROLE' && <Select label={t('Role')} required empty={t('Choose')} options={roleOptions} {...bind('roleId')} />}{s.approverKind === 'USER' && <Select label={t('Person')} required empty={t('Choose')} options={(users.data ?? []).map((u) => [u.id, u.displayName])} {...bind('userId')} />}
      <Select label={t('If no approver is found')} empty={t('Stop the request')} options={roleOptions} {...bind('fallbackRoleId')} /><Input label={t('Remind after (hours)')} type="number" min="1" required={false} {...bind('remindAfterHours')} />
      <Input label={t('Escalate after (hours)')} type="number" min="1" required={false} {...bind('escalateAfterHours')} /><Select label={t('Escalate to')} empty={t('Nobody')} options={roleOptions} {...bind('escalationRoleId')} />
    </div>{steps.length > 1 && <Button variant="plain" onClick={() => f.set({ steps: steps.filter((_, j) => j !== i) })}>{t('Remove step')}</Button>}</fieldset>; })}
    <section className="stack" aria-live="polite"><h3>{t('Preview')}</h3><Preview steps={steps} who={who} /></section>
    <div><Button icon="plus" onClick={() => f.set({ steps: [...steps, blank] })}>{t('Add step')}</Button></div><Alert>{f.errors.steps ?? f.message}</Alert><FormActions busy={f.busy} onCancel={onClose} label={t('Save new version')} /></form></Modal>;
}
function WorkflowList() {
  const { toast } = useSession(), d = useData<any[]>('/workflows'), [form, setForm] = useState<any>(null), [del, setDel] = useState<any>(null);
  return <><div className="filters"><div className="full row"><Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('Add department workflow')}</Button><Button icon="plus" onClick={() => setForm({ forEmployees: true })}>{t('Add workflow for chosen employees')}</Button></div></div><Loaded of={d}><Table caption={t('Workflows')} rows={d.data ?? []} columns={[
    { label: t('Pass type'), render: (r) => <PassTypeLabel type={r.passType} /> }, { label: t('Applies to'), render: (r) => r.choiceId ? <div>{t('Chosen employees')}<div className="muted small">{t(r.name)}</div></div> : r.departmentName ?? t('All departments') }, { label: t('Steps'), render: (r) => <Preview steps={r.steps} /> }, { label: t('Version'), right: true, render: (r) => r.version },
    { label: '', render: (r) => <div className="row"><Button onClick={() => setForm(r)}>{t('Edit')}</Button>{(r.departmentId || r.choiceId) && <Button variant="plain" onClick={() => setDel(r)}>{t('Remove')}</Button>}</div> }]} /></Loaded>
    {form && <WorkflowForm w={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); toast(say('Workflow saved.')); d.reload(); }} />}
    {del && <Confirm title={t('Remove this workflow?')} text={del.choiceId ? t('Employees who have it will use the workflow of their department.') : t('{departmentName} will use the default {toLowerCase} workflow.', { departmentName: del.departmentName, toLowerCase: typeName(del.passType) })} danger label={t('Remove')} onClose={() => setDel(null)} onConfirm={async () => { await api.del(`/workflows/${del.id}`); d.reload(); }} />}</>;
}
function ReasonForm({ r, onClose, onSaved }: { r: any; onClose: () => void; onSaved: () => void }) {
  const f = useForm<Record<string, any>>({ passType: 'EMPLOYEE', name: '', nameSi: '', returnRequired: true, attachmentRequired: false, isActive: true, ...r });
  return <Modal title={r.id ? t('Edit reason') : t('Add reason')} onClose={onClose}><form className="stack" onSubmit={f.submit(async (v) => { await (r.id ? api.put(`/reasons/${r.id}`, v) : api.post('/reasons', v)); onSaved(); })}>
    {!r.id && <Select label={t('Pass type')} options={PASS_TYPES.map((k) => [k, typeName(k)])} {...f.bind('passType')} />}<Input label={t('Name')} required {...f.bind('name')} /><Input label={t('Name in Sinhala')} lang="si" {...f.bind('nameSi')} />
    <Checkbox label={t('Return is expected')} hint={t('Visitors and vehicles always have to leave again')} {...f.check('returnRequired')} /><Checkbox label={t('Active')} {...f.check('isActive')} />
    <Alert>{f.message}</Alert><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
function ReasonList() {
  const { toast } = useSession(), d = useData<any[]>('/reasons'), [form, setForm] = useState<any>(null);
  return <><div className="filters"><Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('Add reason')}</Button></div><Loaded of={d}><Table caption={t('Reasons')} rows={d.data ?? []} columns={[
    { label: t('Pass type'), render: (r) => <PassTypeLabel type={r.passType} /> }, { label: t('Reason'), render: (r) => local(r) }, { label: t('Return'), render: (r) => (r.returnRequired ? t('Expected') : t('Not expected')) },
    { label: t('Status'), render: (r) => <Badge tone={r.isActive ? 'ok' : ''}>{r.isActive ? t('Active') : t('Inactive')}</Badge> }, { label: '', render: (r) => <Button onClick={() => setForm(r)}>{t('Edit')}</Button> }]} /></Loaded>
    {form && <ReasonForm r={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); toast(say('Reason saved.')); d.reload(); }} />}</>;
}
export function Workflows() {
  const [tab, setTab] = useState<'flows' | 'reasons'>('flows');
  return <><PageHead title={t('Workflows')} /><Panel><Tabs label={t('Workflows')} value={tab} onChange={setTab} items={[['flows', t('Approval workflows')], ['reasons', t('Pass reasons')]]} />{tab === 'flows' ? <WorkflowList /> : <ReasonList />}</Panel>{tab === 'flows' && <p className="muted small" style={{ marginTop: 10 }}>{t('Guardroom records only inform people, so they have no approval workflow.')}</p>}</>;
}
