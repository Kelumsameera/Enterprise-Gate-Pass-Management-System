'use client';
// My Profile: everything people can see and change about their own account.
import { useEffect, useRef, useState } from 'react';
import type { Preferences as PreferencesAnswer, PushInfo } from '@shared/api';
import { ActionForm, type Action } from '@/components/action-form';
import { Alert, Avatar, Badge, Button, Checkbox, DateInput, Facts, Input, Loaded, PageHead, Panel, Select } from '@/components/ui';
import { Language } from '@/components/shell';
import { useData, useForm } from '@/hooks/data';
import { local, mark, say, t } from '@/i18n';
import { useSession } from '@/providers/session';
import { api, ApiError, jpeg, request } from '@/services/api';
import { pushState, turnOff, turnOn, type PushState } from '@/services/push';

/** "Chrome, Windows" instead of the long text a browser sends. Brand names are the same in every language. */
function device(agent: string) {
  const first = (list: [RegExp, string][]) => list.find(([r]) => r.test(agent))?.[1];
  return [first([[/Edg/, 'Microsoft Edge'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox/, 'Firefox'], [/Chrome/, 'Chrome'], [/Safari/, 'Safari']]),
    first([[/Android/, 'Android'], [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Windows/, 'Windows'], [/Mac OS/, 'Mac'], [/Linux/, 'Linux']])].filter(Boolean).join(', ') || agent.slice(0, 60);
}
import { dateTime, fromInput, num, toInput, words } from '@/utils/format';

function Password() {
  const { toast } = useSession(), f = useForm({ current: '', password: '' });
  return <Panel title={t('Password')} id="password"><form className="body stack" onSubmit={f.submit(async (v) => { await api.post('/auth/change-password', v); f.set({ current: '', password: '' }); toast(say('Password changed. Other devices were signed out.')); })}>
    <Input label={t('Current password')} type="password" required autoComplete="current-password" {...f.bind('current')} /><Input label={t('New password')} type="password" hint={t('At least 12 characters')} required minLength={12} autoComplete="new-password" {...f.bind('password')} /><Alert>{f.message}</Alert><div><Button type="submit" variant="primary" busy={f.busy}>{t('Change password')}</Button></div></form></Panel>;
}
const RESULT: Record<string, [string, 'ok' | 'bad']> = { connected: [mark('Google account connected.'), 'ok'], taken: [mark('This Google account is connected to another user.'), 'bad'], failed: [mark('The Google account was not connected. Try again.'), 'bad'] };
function Google({ p, reload }: { p: any; reload: () => void }) {
  const { toast } = useSession(), f = useForm({ password: '' });
  useEffect(() => {
    const r = RESULT[new URLSearchParams(location.search).get('google') ?? ''];
    if (r) { toast(say(r[0]), r[1]); history.replaceState(null, '', location.pathname); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <Panel title={t('Sign in with Google')} action={<Badge tone={p.google ? 'ok' : ''}>{p.google ? t('Connected') : t('Off')}</Badge>}><div className="body stack">
    {p.google ? p.hasPassword ? <div><Button onClick={() => api.del('/profile/google').then(() => { toast(say('Google account disconnected.')); reload(); }, (e) => toast(e.message, 'bad'))}>{t('Disconnect')}</Button></div> : <p>{t('You have no password yet. An administrator can give you a link to set one. Afterwards, connect Google again.')}</p>
      : <form className="stack" onSubmit={f.submit(async (v) => { location.assign((await api.post('/profile/google', v)).url); })}><Input label={t('Current password')} type="password" required autoComplete="current-password" {...f.bind('password')} /><Alert>{f.message}</Alert><div><Button type="submit" icon="google" busy={f.busy}>{t('Connect Google account')}</Button></div></form>}
  </div></Panel>;
}
export function Mfa() {
  const { user, refresh, toast } = useSession(), [setup, setSetup] = useState<any>(null), f = useForm({ code: '' });
  const save = async (v: { code: string }) => { await api.post('/auth/mfa', { enabled: !user.mfaEnabled, code: v.code }); f.set({ code: '' }); setSetup(null); await refresh(); toast(user.mfaEnabled ? say('Multi-factor sign-in is off.') : say('Multi-factor sign-in is on.')); };
  return <Panel title={t('Multi-factor sign-in')} action={<Badge tone={user.mfaEnabled ? 'ok' : ''}>{user.mfaEnabled ? t('On') : t('Off')}</Badge>}><div className="body stack">
    {!user.mfaEnabled && !setup && <><p>{t('Use an authenticator app for a second step when you sign in.')}</p><div><Button onClick={() => api.post('/auth/mfa/setup').then(setSetup, (e) => toast(e.message, 'bad'))}>{t('Set up')}</Button></div></>}
    {(user.mfaEnabled || setup) && <form className="stack" onSubmit={f.submit(save)}>
      {setup && <><p>{t('Scan this code with your authenticator app, or enter the key by hand.')}</p><img className="qr" style={{ maxWidth: 180 }} src={setup.qr} alt={t('Authenticator setup code')} /><code className="wrap">{setup.secret}</code></>}
      <Input label={user.mfaEnabled ? t('Code, to turn it off') : t('Code from the app')} inputMode="numeric" required autoComplete="one-time-code" {...f.bind('code')} /><Alert>{f.message}</Alert><div><Button type="submit" variant={user.mfaEnabled ? '' : 'primary'} busy={f.busy}>{user.mfaEnabled ? t('Turn off') : t('Turn on')}</Button></div></form>}
  </div></Panel>;
}
function Delegations() {
  const { toast } = useSession(), d = useData('/delegations'), f = useForm<Record<string, any>>({ toUserId: '', startsAt: toInput(new Date()), endsAt: '', reason: '' });
  return <Panel id="delegate" title={t('Delegate my approvals')}><div className="body stack"><Loaded of={d}>{d.data && <>
    {d.data.delegations.map((x: any) => <div key={x.id} className="row"><div className="grow">{x.toName}<div className="muted small">{t('{startsAt} to {endsAt}', { startsAt: dateTime(x.startsAt), endsAt: dateTime(x.endsAt) })}</div></div><Button onClick={() => api.del(`/delegations/${x.id}`).then(d.reload, (e) => toast(e.message, 'bad'))}>{t('End now')}</Button></div>)}
    <form className="grid2" onSubmit={f.submit(async (v) => { await api.post('/delegations', { ...v, toUserId: num(v.toUserId), startsAt: fromInput(v.startsAt), endsAt: fromInput(v.endsAt) }); toast(say('Delegation saved.')); d.reload(); })}>
      <Select label={t('To')} required empty={t('Choose an approver')} options={d.data.candidates.map((c: any) => [c.id, c.displayName])} {...f.bind('toUserId')} /><Input label={t('Reason')} required={false} {...f.bind('reason')} /><DateInput label={t('From')} required {...f.bind('startsAt')} /><DateInput label={t('Until')} required {...f.bind('endsAt')} />
      <div className="full"><Alert>{f.message}</Alert></div><div><Button type="submit" busy={f.busy}>{t('Delegate')}</Button></div></form></>}</Loaded></div></Panel>;
}
function Preferences() {
  const { toast } = useSession(), d = useData<PreferencesAnswer>('/notifications/preferences'), p = d.data;
  return <Panel title={t('Email notifications')}><div className="body stack" style={{ gap: 6 }}><Loaded of={d}>{p && <>{!p.emailAvailable && <Alert tone="info">{t('Email is not set up for your account. You still get notifications in the app.')}</Alert>}
    {p.items.map((x) => <Checkbox key={x.eventType} label={words(x.eventType)} hint={x.mandatory && p.emailAvailable ? t('Always sent') : undefined} checked={p.emailAvailable && (x.email || x.mandatory)} disabled={!p.emailAvailable || x.mandatory} onChange={(e) => api.put('/notifications/preferences', { eventType: x.eventType, email: e.target.checked }).then(d.reload, (er) => toast(er.message, 'bad'))} />)}</>}</Loaded></div></Panel>;
}
/** Messages on this phone or computer while the app is closed. Hidden when the system has no keys for it. */
function PushMessages() {
  const { toast } = useSession(), d = useData<PushInfo>('/push'), [state, setState] = useState<PushState | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (d.data) void pushState(d.data.devices).then(setState, () => setState('unsupported')); }, [d.data]);
  const key = d.data?.key;
  if (!d.data?.available || !key || !state) return null;
  const change = async (on: boolean) => {
    setBusy(true);
    try { if (on) { const s = await turnOn(key); setState(s); if (s === 'on') toast(say('This device now gets messages.')); } else { await turnOff(); setState('off'); } }
    catch (e) { toast(e instanceof ApiError ? e.message : say('This browser could not turn on messages. Try again or use another browser.'), 'bad'); }
    setBusy(false);
  };
  return <Panel title={t('Messages on this device')} action={<Badge tone={state === 'on' ? 'ok' : ''}>{state === 'on' ? t('On') : t('Off')}</Badge>}><div className="body stack">
    <p>{t('Get a short message when something needs your attention, also while this page is closed. Details stay in the system: the message shows only the title.')}</p>
    {state === 'unsupported' ? <Alert tone="info">{t('This browser does not support messages. On an iPhone, first add this site to the home screen and open it from there.')}</Alert>
      : state === 'blocked' ? <Alert tone="warn">{t('Messages are blocked in this browser. Allow notifications for this site in the browser settings, then reload the page.')}</Alert>
        : <div><Button busy={busy} variant={state === 'on' ? '' : 'primary'} onClick={() => change(state !== 'on')}>{state === 'on' ? t('Turn off') : t('Turn on')}</Button></div>}</div></Panel>;
}
function Sessions() {
  const { toast } = useSession(), d = useData<any[]>('/auth/sessions');
  return <Panel title={t('Signed-in devices')}><Loaded of={d}><ul className="list">{d.data?.map((s) => <li key={s.id}><div className="grow wrap small"><span title={s.userAgent}>{device(s.userAgent)}</span><div className="muted">{t('{ip}, last used {lastSeenAt}', { ip: s.ip, lastSeenAt: dateTime(s.lastSeenAt) })}</div></div>{s.current ? <Badge tone="ok">{t('This device')}</Badge> : <Button onClick={() => api.del(`/auth/sessions/${s.id}`).then(d.reload, (e) => toast(e.message, 'bad'))}>{t('Sign out')}</Button>}</li>)}</ul></Loaded></Panel>;
}
function Photo({ p, reload }: { p: any; reload: () => void }) {
  const { refresh, toast } = useSession(), input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ blob: Blob; url: string } | null>(null), [busy, setBusy] = useState(false);
  const drop = () => { if (file) URL.revokeObjectURL(file.url); setFile(null); };
  const choose = async (f?: File) => { if (!f) return; try { const blob = await jpeg(f, 600); drop(); setFile({ blob, url: URL.createObjectURL(blob) }); } catch (e) { toast((e as Error).message, 'bad'); } };
  const send = async (job: Promise<unknown>, done: string) => { setBusy(true); try { await job; drop(); reload(); await refresh(); toast(done); } catch (e) { toast((e as Error).message, 'bad'); } setBusy(false); };
  return <div className="me-photo">{file ? <img className="avatar" style={{ width: 96, height: 96 }} src={file.url} alt={t('New photo')} /> : <Avatar name={p.displayName} photoId={p.photoId} size={96} />}
    <input ref={input} type="file" className="sr" tabIndex={-1} aria-label={t('Choose a photo')} accept="image/jpeg,image/png,image/webp" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
    <div className="row">{file ? <><Button variant="primary" busy={busy} onClick={() => send(request('PUT', '/profile/photo', file.blob), say('Photo saved.'))}>{t('Save photo')}</Button><Button onClick={drop}>{t('Cancel')}</Button></>
      : <><Button icon="camera" onClick={() => input.current?.click()}>{p.photoId ? t('Change photo') : t('Add a photo')}</Button>{p.ownPhoto && <Button variant="plain" busy={busy} onClick={() => send(api.del('/profile/photo'), say('Photo removed.'))}>{t('Remove')}</Button>}</>}</div></div>;
}
function Details({ p, reload }: { p: any; reload: () => void }) {
  const { refresh, toast } = useSession(), first = { displayName: p.displayName, phone: p.phone ?? '' }, f = useForm<Record<string, any>>(first), changed = f.values.displayName !== first.displayName || f.values.phone !== first.phone;
  return <form className="grid2" onSubmit={f.submit(async (v) => { await api.patch('/profile', { ...v, version: p.version }); toast(say('Profile saved.')); await refresh(); reload(); })}>
    <Input label={t('Display name')} required maxLength={120} {...f.bind('displayName')} /><Input label={t('Phone')} type="tel" required={false} maxLength={40} {...f.bind('phone')} />
    <div className="full"><Alert>{f.message}</Alert></div>
    <div className="row full"><Button type="submit" variant="primary" busy={f.busy} disabled={!changed}>{t('Save changes')}</Button>{changed && <Button onClick={() => f.set(first)}>{t('Cancel')}</Button>}</div></form>;
}
export function Profile() {
  const { can, refresh, toast } = useSession(), d = useData('/profile'), p = d.data, [action, setAction] = useState<Action | null>(null);
  const confirm: Action = { title: t('Confirm your email address'), text: t('Enter the 6-digit code we sent to {email}.', { email: p?.pendingEmail ?? t('the new address') }), label: t('Confirm'), post: '/profile/email/confirm', fields: [{ key: 'code', label: t('Code') }], done: say('Email address changed.') };
  const change: Action = { title: t('Change email address'), text: t('Password links go to this address, so it has to be confirmed with a code.'), label: t('Send code'), post: '/profile/email', fields: [{ key: 'email', label: t('New email address') }, { key: 'password', label: t('Current password'), kind: 'password' }], done: say('The code was sent.') };
  return <><PageHead title={t('My Profile')}><Language /></PageHead><Loaded of={d}>{p && <div className="split"><div className="stack">
    <Panel><div className="body me"><Photo p={p} reload={d.reload} /><div className="grow stack"><div><h2 className="me-name">{p.displayName}</h2><div className="muted">{[p.designation && t(p.designation), p.departmentName].filter(Boolean).join(', ')}</div></div><Details key={p.version} p={p} reload={d.reload} /></div></div></Panel>
    <Panel title={t('Official details')}><div className="body stack"><Facts items={[[t('Username'), p.username], [t('Full name'), p.fullName], [t('Employee Number'), p.employeeNo], [t('Designation'), p.designation && t(p.designation)], [t('Department'), p.departmentName], [t('Roles'), p.roles.map((r: string) => t(r)).join(', ')], [t('Gates'), p.gates.map((g: any) => local(g)).join(', ')],
      [t('Email'), <span key="e" className="row">{p.email ?? t('None')}{p.emailAvailable && <Button variant="plain" onClick={() => setAction(change)}>{t('Change')}</Button>}{p.pendingEmail && <Button onClick={() => setAction(confirm)}>{t('Enter code')}</Button>}</span>]]} />
      <p className="muted small">{t('HR or an administrator can correct these details.')}</p></div></Panel>
    {can('approval.decide') && <Delegations />}<Sessions /></div>
    <div className="stack">{p.hasPassword && <Password />}{p.googleAvailable && <Google p={p} reload={d.reload} />}<Mfa /><PushMessages /><Preferences /></div></div>}</Loaded>
    {action && <ActionForm key={action.post} a={action} onClose={() => setAction(null)} onDone={(m) => { toast(m); d.reload(); if (action.post.endsWith('confirm')) { setAction(null); void refresh(); } else setAction(confirm); }} />}</>;
}
