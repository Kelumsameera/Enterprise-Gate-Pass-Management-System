'use client';
import { useState } from 'react';
import { Alert, Badge, Button, Checkbox, Confirm, DateInput, EmployeePicker, FormActions, Input, Loaded, Modal, MultiCheck, PageHead, Pager, Panel, Select, Table } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api, download, qs, request, type ApiError } from '@/services/api';
import { local, mark, say, t } from '@/i18n';
import { num, words } from '@/utils/format';
import { WorkflowSelect } from './workflows';

const supervisorFields = (f: ReturnType<typeof useForm<Record<string, any>>>, hint: string) => (['EXECUTIVE', 'MANAGER'] as const).map((level) => (
  <EmployeePicker key={level} label={t(level === 'EXECUTIVE' ? mark('Executive approver') : mark('Manager approver'))} hint={hint} value={f.values.supervisors[level]} onChange={(id) => f.set({ supervisors: { ...f.values.supervisors, [level]: id } })} />));
const supervisorIds = (s: any) => ({ EXECUTIVE: s?.EXECUTIVE?.id ?? null, MANAGER: s?.MANAGER?.id ?? null });

// --- Employees ---------------------------------------------------------------
function EmployeeForm({ e, onClose, onSaved }: { e: any; onClose: () => void; onSaved: () => void }) {
  const departments = useData<any[]>('/departments');
  const [photo, setPhoto] = useState<File | null>(null);
  const f = useForm<Record<string, any>>({ employeeNo: '', fullName: '', departmentId: '', designation: '', email: '', phone: '', joinedOn: '', workflowId: '', ...e, supervisors: supervisorIds(e.supervisors) });
  return <Modal title={e.id ? t('Edit employee') : t('Add employee')} onClose={onClose}><form className="grid2" onSubmit={f.submit(async (v) => {
    const body = { ...v, departmentId: num(v.departmentId), workflowId: num(v.workflowId) };
    const id = e.id ?? (await api.post('/employees', body)).id;
    if (e.id) await api.put(`/employees/${id}`, body);
    if (photo) await request('PUT', `/employees/${id}/photo`, photo);
    onSaved();
  })}>
    <Input label={t('Employee number')} required {...f.bind('employeeNo')} /><Input label={t('Full name')} required {...f.bind('fullName')} />
    <Select label={t('Department')} required empty={t('Choose')} options={(departments.data ?? []).filter((d) => d.isActive || d.id === e.departmentId).map((d) => [d.id, local(d)])} {...f.bind('departmentId')} /><Input label={t('Designation')} required={false} {...f.bind('designation')} />
    <Input label={t('Email')} type="email" required={false} {...f.bind('email')} /><Input label={t('Phone')} required={false} {...f.bind('phone')} /><DateInput kind="date" label={t('Joining date')} {...f.bind('joinedOn')} />
    <Input label={t('Photo')} hint={t('PNG or JPEG, shown at gate verification')} type="file" accept=".png,.jpg,.jpeg" onChange={(x) => setPhoto(x.target.files?.[0] ?? null)} />
    {supervisorFields(f, t('Leave empty to use the department approver'))}
    <div className="full"><WorkflowSelect empty={t('Department default')} hint={t('Who approves the gate passes of this employee. Requests already submitted keep their steps.')} {...f.bind('workflowId')} /></div>
    <div className="full"><Alert>{f.message}</Alert></div><FormActions busy={f.busy} onCancel={onClose} />
  </form></Modal>;
}
function ImportForm({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string) => void }) {
  const [file, setFile] = useState<File | null>(null), [update, setUpdate] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<ApiError | null>(null);
  return <Modal title={t('Import employees')} onClose={onClose}><form className="stack" onSubmit={async (e) => {
    e.preventDefault(); if (!file) return; setBusy(true); setError(null);
    try { const r = await request('POST', `/employees/import?update=${update}`, file); onSaved(say('{created} added, {updated} updated.', { created: r.data.created, updated: r.data.updated })); } catch (x) { setError(x as ApiError); setBusy(false); }
  }}>
    <p>{t('Use a CSV or Excel file with the columns below. The last three are optional.')}<br /><code>employee_no, full_name, department_code, designation, email, phone</code></p>
    <Input label={t('File')} type="file" required accept=".csv,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
    <Checkbox label={t('Update employees that already exist')} checked={update} onChange={(e) => setUpdate(e.target.checked)} />
    {error && <Alert>{error.message}{error.details.length > 0 && <ul>{error.details.map((d) => <li key={d.field}>{d.field}: {d.message}</li>)}</ul>}</Alert>}
    <FormActions busy={busy} onCancel={onClose} label={t('Import')} /></form></Modal>;
}
export function Employees() {
  const { can, toast } = useSession(), edit = can('employee.manage');
  const [q, setQ] = useState<Record<string, any>>({ status: 'ACTIVE' });
  const d = useData<any[]>('/employees' + qs(q)), departments = useData<any[]>('/departments');
  const [form, setForm] = useState<any>(null), [importing, setImporting] = useState(false), [toggle, setToggle] = useState<any>(null);
  const saved = (m: string) => { setForm(null); setImporting(false); toast(m); d.reload(); };
  const set = (p: object) => setQ({ ...q, page: 1, ...p });
  return <><PageHead title={t('Employees')}>{edit && <><Button onClick={() => download('/employees/export').catch((e) => toast(e.message, 'bad'))}>{t('Export')}</Button><Button onClick={() => setImporting(true)}>{t('Import')}</Button><Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('Add employee')}</Button></>}</PageHead>
    <Panel><div className="filters"><Input label={t('Search')} type="search" wide placeholder={t('Name or employee number')} value={q.q ?? ''} onChange={(e) => set({ q: e.target.value })} />
      <Select label={t('Department')} empty={t('All')} options={(departments.data ?? []).map((x) => [x.id, local(x)])} value={q.departmentId ?? ''} onChange={(e) => set({ departmentId: e.target.value })} /><Select label={t('Status')} empty={t('All')} options={[['ACTIVE', t('Active')], ['INACTIVE', t('Inactive')]]} value={q.status} onChange={(e) => set({ status: e.target.value })} /></div>
      <Loaded of={d}><Table caption={t('Employees')} busy={d.loading} rows={d.data ?? []} empty={t('No employees match.')} sort={{ key: q.sort ?? 'name', dir: 'asc' }} onSort={(sort) => set({ sort })} columns={[
        { label: t('Number'), sort: 'number', render: (r) => r.employeeNo }, { label: t('Name'), sort: 'name', render: (r) => <div>{r.fullName}<div className="muted small">{t(r.designation ?? '')}</div></div> }, { label: t('Department'), render: (r) => r.departmentName },
        { label: t('Approvers'), render: (r) => r.supervisors.EXECUTIVE || r.supervisors.MANAGER ? [r.supervisors.EXECUTIVE?.name, r.supervisors.MANAGER?.name].filter(Boolean).join(', ') : <span className="muted">{t('Department default')}</span> },
        { label: t('Status'), render: (r) => <Badge tone={r.status === 'ACTIVE' ? 'ok' : ''}>{words(r.status)}</Badge> },
        { label: '', render: (r) => edit ? <div className="row"><Button onClick={() => setForm(r)}>{t('Edit')}</Button><Button variant="plain" onClick={() => setToggle(r)}>{r.status === 'ACTIVE' ? t('Deactivate') : t('Activate')}</Button></div> : null },
      ]} /><Pager meta={d.meta} onPage={(page) => setQ({ ...q, page })} /></Loaded></Panel>
    {form && <EmployeeForm e={form} onClose={() => setForm(null)} onSaved={() => saved(say('Employee saved.'))} />}
    {importing && <ImportForm onClose={() => setImporting(false)} onSaved={saved} />}
    {toggle && <Confirm title={t(toggle.status === 'ACTIVE' ? mark('Deactivate {name}?') : mark('Activate {name}?'), { name: toggle.fullName })} text={toggle.status === 'ACTIVE' ? t('Their login is suspended as well.') : t('Their login stays suspended until a user administrator activates it.')} danger={toggle.status === 'ACTIVE'} label={toggle.status === 'ACTIVE' ? t('Deactivate') : t('Activate')} onClose={() => setToggle(null)}
      onConfirm={async () => { await api.post(`/employees/${toggle.id}/status`, { status: toggle.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' }); saved(say('Status changed.')); }} />}</>;
}

// --- Departments ---------------------------------------------------------------
function DepartmentForm({ d, all, onClose, onSaved }: { d: any; all: any[]; onClose: () => void; onSaved: () => void }) {
  const f = useForm<Record<string, any>>({ code: '', name: '', nameSi: '', parentId: '', isActive: true, ...d, supervisors: supervisorIds(d.supervisors) });
  return <Modal title={d.id ? t('Edit department') : t('Add department')} onClose={onClose}><form className="grid2" onSubmit={f.submit(async (v) => { const b = { ...v, parentId: num(v.parentId) }; await (d.id ? api.put(`/departments/${d.id}`, b) : api.post('/departments', b)); onSaved(); })}>
    <Input label={t('Code')} required {...f.bind('code')} /><Input label={t('Name')} required {...f.bind('name')} /><Input label={t('Name in Sinhala')} lang="si" {...f.bind('nameSi')} />
    <Select label={t('Reports to')} empty={t('No parent department')} options={all.filter((x) => x.id !== d.id).map((x) => [x.id, local(x)])} {...f.bind('parentId')} /><div className="full" />
    {supervisorFields(f, t('Needs a login with approval permission'))}
    <Checkbox label={t('Active')} {...f.check('isActive')} /><div className="full"><Alert>{f.message}</Alert></div><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
export function Departments() {
  const { toast } = useSession(), d = useData<any[]>('/departments'), [form, setForm] = useState<any>(null);
  return <><PageHead title={t('Departments')}><Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('Add department')}</Button></PageHead>
    <Panel><Loaded of={d}><Table caption={t('Departments')} rows={d.data ?? []} columns={[
      { label: t('Code'), render: (r) => r.code }, { label: t('Name'), render: (r) => <div>{local(r)}{r.parentName && <div className="muted small">{t('Reports to {parentName}', { parentName: r.parentName })}</div>}</div> },
      { label: t('Executive'), render: (r) => r.supervisors.EXECUTIVE?.name ?? <span className="muted">{t('From parent')}</span> }, { label: t('Manager'), render: (r) => r.supervisors.MANAGER?.name ?? <span className="muted">{t('From parent')}</span> },
      { label: t('Employees'), right: true, render: (r) => r.employeeCount }, { label: t('Passes, 30 days'), right: true, render: (r) => r.passes30d }, { label: t('Status'), render: (r) => <Badge tone={r.isActive ? 'ok' : ''}>{r.isActive ? t('Active') : t('Inactive')}</Badge> }, { label: '', render: (r) => <Button onClick={() => setForm(r)}>{t('Edit')}</Button> },
    ]} /></Loaded></Panel>
    {form && <DepartmentForm d={form} all={d.data ?? []} onClose={() => setForm(null)} onSaved={() => { setForm(null); toast(say('Department saved.')); d.reload(); }} />}</>;
}

// --- Gates -----------------------------------------------------------------------
const DIRECTIONS = [['BOTH', mark('Entry and exit')], ['IN', mark('Entry only')], ['OUT', mark('Exit only')]] as const;
function GateForm({ g, onClose, onSaved }: { g: any; onClose: () => void; onSaved: () => void }) {
  const officers = useData<any[]>('/gates/officers');
  const f = useForm<Record<string, any>>({ code: '', name: '', nameSi: '', location: '', direction: 'BOTH', opensAt: '', closesAt: '', isActive: true, ...g, officerIds: (g.officers ?? []).map((o: any) => o.id) });
  return <Modal title={g.id ? t('Edit gate') : t('Add gate')} onClose={onClose}><form className="grid2" onSubmit={f.submit(async (v) => { await (g.id ? api.put(`/gates/${g.id}`, v) : api.post('/gates', v)); onSaved(); })}>
    <Input label={t('Code')} required {...f.bind('code')} /><Input label={t('Name')} required {...f.bind('name')} /><Input label={t('Name in Sinhala')} lang="si" {...f.bind('nameSi')} /><Input label={t('Location')} required={false} {...f.bind('location')} /><Select label={t('Direction')} options={DIRECTIONS.map(([k, l]) => [k, t(l)])} {...f.bind('direction')} />
    <DateInput kind="time" label={t('Opens')} {...f.bind('opensAt')} /><DateInput kind="time" label={t('Closes')} {...f.bind('closesAt')} />
    <MultiCheck label={t('Assigned officers')} options={(officers.data ?? []).map((o) => [o.id, o.displayName])} value={f.values.officerIds} onChange={(officerIds) => f.set({ officerIds })} />
    <Checkbox label={t('Active')} {...f.check('isActive')} /><div className="full"><Alert>{f.message}</Alert></div><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
export function Gates() {
  const { toast } = useSession(), d = useData<any[]>('/gates'), [form, setForm] = useState<any>(null);
  return <><PageHead title={t('Gates')}><Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('Add gate')}</Button></PageHead>
    <Panel><Loaded of={d}><Table caption={t('Gates')} empty={t('Add your first gate to start recording movements.')} rows={d.data ?? []} columns={[
      { label: t('Code'), render: (r) => r.code }, { label: t('Name'), render: (r) => <div>{local(r)}<div className="muted small">{r.location}</div></div> }, { label: t('Direction'), render: (r) => t(DIRECTIONS.find(([k]) => k === r.direction)![1]) }, { label: t('Hours'), render: (r) => (r.opensAt ? t('{opensAt} to {closesAt}', { opensAt: r.opensAt, closesAt: r.closesAt }) : t('Always open')) },
      { label: t('Officers'), render: (r) => r.officers?.map((o: any) => o.name).join(', ') || <span className="muted">{t('None assigned')}</span> }, { label: t('Status'), render: (r) => <Badge tone={r.isActive ? 'ok' : ''}>{r.isActive ? t('Active') : t('Inactive')}</Badge> }, { label: '', render: (r) => <Button onClick={() => setForm(r)}>{t('Edit')}</Button> },
    ]} /></Loaded></Panel>
    {form && <GateForm g={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); toast(say('Gate saved.')); d.reload(); }} />}</>;
}
