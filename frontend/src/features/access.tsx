'use client';
import { useState } from 'react';
import { Alert, Avatar, Badge, Button, Checkbox, Confirm, Empty, EmployeePicker, FormActions, Input, Loaded, Modal, MultiCheck, PageHead, Pager, Panel, Select, Table, Tabs } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api, qs } from '@/services/api';
import { local, say, t } from '@/i18n';
import { dateTime, words } from '@/utils/format';

function UserForm({ u, onClose, onSaved }: { u: any; onClose: () => void; onSaved: (link?: any) => void }) {
  const roles = useData<any[]>('/roles'), departments = useData<any[]>('/departments');
  const f = useForm<Record<string, any>>({ username: '', displayName: '', email: '', employeeId: null, departmentIds: [], ...u, roleIds: (u.roles ?? []).map((r: any) => r.id) });
  return <Modal title={u.id ? t('Edit user') : t('Add user')} onClose={onClose}><form className="grid2" onSubmit={f.submit(async (v) => { if (u.id) { await api.put(`/users/${u.id}`, v); onSaved(); } else onSaved(await api.post('/users', v)); })}>
    <Input label={t('Username')} required autoComplete="off" {...f.bind('username')} /><Input label={t('Display name')} required {...f.bind('displayName')} /><Input label={t('Email')} type="email" required={false} {...f.bind('email')} />
    <EmployeePicker label={t('Employee record')} hint={t('Needed to request or approve passes')} value={f.values.employeeId} onChange={(employeeId) => f.set({ employeeId })} />
    <MultiCheck label={t('Roles')} options={(roles.data ?? []).map((r) => [r.id, t(r.name)])} value={f.values.roleIds} onChange={(roleIds) => f.set({ roleIds })} />
    <MultiCheck label={t('Extra departments this user may view')} options={(departments.data ?? []).map((d) => [d.id, local(d)])} value={f.values.departmentIds} onChange={(departmentIds) => f.set({ departmentIds })} />
    <div className="full"><Alert>{f.errors.roleIds ?? f.message}</Alert></div><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
const PasswordLink = ({ r, onClose }: { r: any; onClose: () => void }) => <Modal title={t('Password link')} onClose={onClose}><div className="stack">
  <Alert tone={r.emailed ? 'ok' : 'info'}>{r.emailed ? t('The link was emailed to the user.') : t('Give this link to the user privately. It works once and is shown only now.')}</Alert>
  <Input label={t('Link')} readOnly value={r.link} onFocus={(e) => e.target.select()} /><div className="actions"><Button onClick={() => navigator.clipboard?.writeText(r.link)}>{t('Copy link')}</Button><Button variant="primary" onClick={onClose}>{t('Done')}</Button></div></div></Modal>;

/** Choose a person, then tick what they may do. */
function GiveAccess({ start }: { start: any }) {
  const { user } = useSession(), [q, setQ] = useState(''), [u, setU] = useState<any>(start);
  const d = useData<any[]>(u ? null : '/users' + qs({ q, pageSize: 10 }));
  if (u) return <AccessForm key={u.id} u={u} onDone={() => setU(null)} />;
  return <><div className="filters"><Input label={t('Find a person')} type="search" wide placeholder={t('Name, username or employee no.')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
    <Loaded of={d}><ul className="list">{(d.data ?? []).map((x) => <li key={x.id}><Avatar name={x.displayName} size={36} /><div className="grow wrap"><strong>{x.displayName}</strong><div className="muted small">{[x.employeeNo, x.departmentName, x.roles.map((r: any) => t(r.name)).join(', ')].filter(Boolean).join(', ')}</div></div>
      {x.id === user.id ? <span className="muted small">{t('This is you')}</span> : <Button onClick={() => setU(x)}>{t('Select')}</Button>}</li>)}</ul>{d.data?.length === 0 && <Empty>{t('Nobody found.')}</Empty>}</Loaded></>;
}
function AccessForm({ u, onDone }: { u: any; onDone: () => void }) {
  const { toast } = useSession(), roles = useData<any[]>('/roles'), all = useData<any[]>('/permissions');
  const f = useForm<Record<string, any>>({ roleIds: u.roles.map((r: any) => r.id), extraPermissions: u.extraPermissions }), v = f.values;
  const given = (roles.data ?? []).filter((r) => v.roleIds.includes(r.id)).flatMap((r) => r.permissions);
  return <form className="body stack" onSubmit={f.submit(async () => { await api.put(`/users/${u.id}/access`, { ...v, extraPermissions: v.extraPermissions.filter((k: string) => !given.includes(k)) }); toast(say('Permissions of {name} saved.', { name: u.displayName })); onDone(); })}>
    <div className="row"><Avatar name={u.displayName} size={44} /><div className="grow wrap"><h2>{u.displayName}</h2><div className="muted small">{[u.username, u.departmentName].filter(Boolean).join(', ')}</div></div><Button onClick={onDone}>{t('Choose another person')}</Button></div>
    <MultiCheck label={t('Roles')} options={(roles.data ?? []).map((r) => [r.id, t(r.name)])} value={v.roleIds} onChange={(roleIds) => f.set({ roleIds })} />
    <MultiCheck label={t('Permissions')} options={(all.data ?? []).map((p) => [p.key, t(p.description)])} fixed={{ values: given, why: t('Comes with the role') }} value={v.extraPermissions} onChange={(extraPermissions) => f.set({ extraPermissions })} />
    <p className="muted small">{t('Permissions you tick here are only for this person. They work at once.')}</p>
    <Alert>{f.errors.roleIds ?? f.message}</Alert><FormActions busy={f.busy} onCancel={onDone} /></form>;
}

function UserList({ onAccess }: { onAccess?: (u: any) => void }) {
  const { toast, user } = useSession();
  const [q, setQ] = useState<Record<string, any>>({}), d = useData<any[]>('/users' + qs(q));
  const [form, setForm] = useState<any>(null), [link, setLink] = useState<any>(null), [ask, setAsk] = useState<{ u: any; what: 'status' | 'reset' } | null>(null), [clearMfa, setClearMfa] = useState(false);
  const active = ask?.u.status !== 'SUSPENDED';
  return <><div className="filters"><Input label={t('Search')} type="search" wide value={q.q ?? ''} onChange={(e) => setQ({ ...q, page: 1, q: e.target.value })} /><Select label={t('Status')} empty={t('All')} options={['ACTIVE', 'PENDING', 'SUSPENDED'].map((s) => [s, words(s)])} value={q.status ?? ''} onChange={(e) => setQ({ ...q, page: 1, status: e.target.value })} /><Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('Add user')}</Button></div>
    <Loaded of={d}><Table caption={t('Users')} busy={d.loading} rows={d.data ?? []} columns={[
      { label: t('User'), render: (r) => <div>{r.displayName}<div className="muted small">{r.username}{r.employeeNo && `, ${r.employeeNo}`}</div></div> }, { label: t('Roles'), render: (r) => r.roles.map((x: any) => t(x.name)).join(', ') }, { label: t('Department'), render: (r) => r.departmentName },
      { label: t('Last sign-in'), render: (r) => dateTime(r.lastLoginAt) || t('Never') }, { label: 'MFA', render: (r) => (r.mfaEnabled ? t('On') : t('Off')) }, { label: t('Status'), render: (r) => <Badge tone={r.status === 'ACTIVE' ? 'ok' : r.status === 'SUSPENDED' ? 'bad' : 'warn'}>{words(r.status)}</Badge> },
      { label: '', render: (r) => <div className="row"><Button onClick={() => setForm(r)}>{t('Edit')}</Button>{onAccess && r.id !== user.id && <Button onClick={() => onAccess(r)}>{t('Permissions')}</Button>}{r.status !== 'SUSPENDED' && <Button onClick={() => { setClearMfa(false); setAsk({ u: r, what: 'reset' }); }}>{t('Password link')}</Button>}{r.id !== user.id && <Button variant="plain" onClick={() => setAsk({ u: r, what: 'status' })}>{r.status === 'SUSPENDED' ? t('Activate') : t('Suspend')}</Button>}</div> },
    ]} /><Pager meta={d.meta} onPage={(page) => setQ({ ...q, page })} /></Loaded>
    {form && <UserForm u={form} onClose={() => setForm(null)} onSaved={(r) => { setForm(null); setLink(r ?? null); toast(say('User saved.')); d.reload(); }} />}
    {link && <PasswordLink r={link} onClose={() => setLink(null)} />}
    {ask?.what === 'status' && <Confirm title={`${active ? t('Suspend') : t('Activate')} ${ask.u.displayName}?`} text={active ? t('They are signed out everywhere immediately.') : t('They can sign in again.')} danger={active} label={active ? t('Suspend') : t('Activate')} onClose={() => setAsk(null)} onConfirm={async () => { await api.post(`/users/${ask.u.id}/status`, { status: active ? 'SUSPENDED' : 'ACTIVE' }); toast(say('Status changed.')); d.reload(); }} />}
    {ask?.what === 'reset' && <Confirm title={t('Create a password link for {displayName}?', { displayName: ask.u.displayName })} label={t('Create link')} onClose={() => setAsk(null)} onConfirm={async () => { setLink(await api.post(`/users/${ask.u.id}/reset`, { clearMfa })); d.reload(); }}
      text={<div className="stack"><p>{t('Earlier links stop working. The user is notified.')}</p>{ask.u.mfaEnabled && <Checkbox label={t('Also turn off multi-factor sign-in (lost phone)')} checked={clearMfa} onChange={(e) => setClearMfa(e.target.checked)} />}</div>} />}</>;
}

function RoleForm({ r, onClose, onSaved }: { r: any; onClose: () => void; onSaved: () => void }) {
  const all = useData<any[]>('/permissions'), f = useForm<Record<string, any>>({ name: '', description: '', permissions: [], ...r });
  return <Modal wide title={r.id ? t('Edit role') : t('Add role')} onClose={onClose}><form className="grid2" onSubmit={f.submit(async (v) => { await (r.id ? api.put(`/roles/${r.id}`, v) : api.post('/roles', v)); onSaved(); })}>
    <Input label={t('Name')} required {...f.bind('name')} /><Input label={t('Description')} required={false} {...f.bind('description')} />
    <MultiCheck label={t('Permissions')} options={(all.data ?? []).map((p) => [p.key, t(p.description)])} value={f.values.permissions} onChange={(permissions) => f.set({ permissions })} />
    <div className="full"><Alert>{f.message}</Alert></div><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
function RoleList() {
  const { toast } = useSession(), d = useData<any[]>('/roles'), [form, setForm] = useState<any>(null), [del, setDel] = useState<any>(null);
  return <><div className="filters"><Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('Add role')}</Button></div><Loaded of={d}><Table caption={t('Roles')} rows={d.data ?? []} columns={[
    { label: t('Role'), render: (r) => <div>{t(r.name)}<div className="muted small">{t(r.description)}</div></div> }, { label: t('Permissions'), right: true, render: (r) => r.permissions.length }, { label: t('Users'), right: true, render: (r) => r.userCount },
    { label: '', render: (r) => r.key === 'SUPER_ADMIN' ? <span className="muted">{t('Fixed')}</span> : <div className="row"><Button onClick={() => setForm(r)}>{t('Edit')}</Button>{!r.isSystem && r.userCount === 0 && <Button variant="plain" onClick={() => setDel(r)}>{t('Delete')}</Button>}</div> }]} /></Loaded>
    {form && <RoleForm r={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); toast(say('Role saved.')); d.reload(); }} />}
    {del && <Confirm title={t('Delete {name}?', { name: del.name })} text={t('No users have this role.')} danger label={t('Delete')} onClose={() => setDel(null)} onConfirm={async () => { await api.del(`/roles/${del.id}`); d.reload(); }} />}</>;
}
export function Access() {
  const { can } = useSession(), both = can('user.manage') && can('role.manage'), [person, setPerson] = useState<any>(null), tabs = [...(can('user.manage') ? [['users', t('Users')]] : []), ...(both ? [['access', t('Give permissions')]] : []), ...(can('role.manage') ? [['roles', t('Roles and permissions')]] : [])] as [string, string][];
  const [tab, setTab] = useState(tabs[0]?.[0]);
  return <><PageHead title={t('Users and roles')} /><Panel><Tabs label={t('Users and roles')} value={tab} onChange={(k) => { setPerson(null); setTab(k); }} items={tabs} />{tab === 'users' ? <UserList onAccess={both ? (u) => { setPerson(u); setTab('access'); } : undefined} /> : tab === 'access' ? <GiveAccess start={person} /> : tab === 'roles' ? <RoleList /> : null}</Panel></>;
}
