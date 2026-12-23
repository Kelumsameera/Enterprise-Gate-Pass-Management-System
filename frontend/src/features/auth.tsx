'use client';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import phone from '@/assets/gate-phone.webp';
import wide from '@/assets/gate-wide.webp';
import { Icon, type IconName } from '@/components/icons';
import { Alert, Button, Input } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { LanguageSwitch, languageChosen, mark, pageLanguage, say, t, useLanguage } from '@/i18n';
import { api, ApiError } from '@/services/api';
import { installed } from '@/services/apps';

const never = () => () => {};
/** Part of the address. Empty until scripts run, so the server and the browser draw the same page. */
const useQuery = (key: string) => useSyncExternalStore(never, () => new URLSearchParams(location.search).get(key) ?? '', () => '');
/** Where to go after signing in: only ever a page of this site. */
function home() {
  const next = new URL(new URLSearchParams(location.search).get('next') ?? '/', location.origin);
  return next.origin === location.origin ? next.href : '/';
}
const GOOGLE: Record<string, string> = {
  failed: mark('Google sign-in did not work. Try again, or use your username and password.'), closed: mark('This account is locked or inactive. Ask HR or an administrator.'),
  unknown: mark('This Google account is not connected to a user. Sign in with your password, then connect it in My Profile.'),
};
function GoogleButton({ label }: { label: string }) {
  const f = useForm({});
  return <><Button icon="google" busy={f.busy} onClick={() => f.run(async () => { location.assign((await api.post('/auth/google', { next: new URLSearchParams(location.search).get('next') ?? '/' })).url); })}>{label}</Button><Alert>{f.message}</Alert></>;
}

const PARTS: [IconName, string][] = [['users', mark('Employee movement')], ['car', mark('Vehicle movement')], ['box', mark('Material and asset control')], ['truck', mark('Shipment and dispatch')], ['badge', mark('Visitor management')], ['bell', mark('Real-time notifications')]];

/** `long` forms scroll over the whole sheet, so its top is wider and the coloured corner is left out. */
export function Frame({ title, long, children }: { title: string; long?: boolean; children: ReactNode }) {
  const brand = useData('/branding');
  const { setLang } = useLanguage(), usual = brand.data?.language;
  useEffect(() => { if (usual && usual !== pageLanguage() && !languageChosen()) setLang(usual); }, [usual]); // eslint-disable-line react-hooks/exhaustive-deps
  // Forms appear once scripts run. Earlier, the browser would submit them itself and put the password in the address.
  const ready = useSyncExternalStore(never, () => true, () => false);
  const [before, place, after] = t('Ask for a gate pass, get it approved, and show it *at the gate*.').split('*');
  return <main className="login">
    <div className="login-side"><picture><source media="(max-width: 940px)" srcSet={phone.src} /><img src={wide.src} alt="" /></picture>
      <div className="login-band"><ul>{PARTS.map(([icon, name]) => <li key={name}><Icon name={icon} size={30} /><span>{t(name)}</span></li>)}</ul><p>{before}<em>{place}</em>{after}</p></div></div>
    <svg className="login-panel" viewBox="0 0 668 914" preserveAspectRatio="none" aria-hidden="true"><path className="paper" d={`M668 0${long ? 'H130C114 0 107 10 105 30' : 'H215C150 0 124 45 112 125'}L3 850C-2 890 8 912 40 914H668Z`} />{!long && <><path fill="#00c9b7" d="M668 757C560 830 420 878 270 898L230 914H668Z" /><path fill="#002750" d="M668 808C560 862 420 892 290 898L120 914H668Z" /></>}</svg>
    <section className="stack">
      <div className="login-name"><img src="/api/v1/branding/logo" alt="" /><strong>{t('Gate Pass Management System')}</strong></div>
      <div className="login-title"><h1>{title}</h1><LanguageSwitch /></div>{ready && children}
    </section></main>;
}

/** On a phone the keyboard would cover the page at once. */
const wideScreen = () => typeof window !== 'undefined' && window.matchMedia('(min-width: 941px)').matches;

/** Not shown in the installed app itself. */
export function AppLink() { return installed() ? null : <a className="btn plain" href="/download"><Icon name="download" />{t('Get the app')}</a>; }

export function Login() {
  const brand = useData('/branding'), google = useQuery('google');
  const [chosen, setMode] = useState<'login' | 'code' | 'forgot' | null>(null), mode = chosen ?? (google === 'code' ? 'code' : 'login'), viaGoogle = google === 'code' && !chosen;
  const [notice, setNotice] = useState('');
  const f = useForm({ username: '', password: '', code: '' });
  const signIn = async (v: typeof f.values) => {
    try { if (viaGoogle) await api.post('/auth/google/code', { code: v.code }); else await api.post('/auth/login', { username: v.username, password: v.password, code: v.code || undefined }); } catch (e) {
      if ((e as ApiError).code === 'MFA_REQUIRED') return setMode('code');
      f.set({ code: '' });
      throw e;
    }
    location.assign(home());
  };
  const forgot = async (v: typeof f.values) => {
    const r = await api.post('/auth/forgot-password', { username: v.username });
    setNotice(r.emailAvailable ? say('If the account exists and has an email address, a reset link is on its way.') : say('Email is not set up on this system. Ask an administrator for a password link.'));
  };
  if (mode === 'forgot') return <Frame title={t('Reset password')}><form className="stack" onSubmit={f.submit(forgot)}>
    <Input label={t('Username')} required autoComplete="username" {...f.bind('username')} /><Alert>{f.message}</Alert><Alert tone="info">{notice}</Alert>
    <Button type="submit" variant="primary" busy={f.busy}>{t('Request reset')}</Button><Button variant="plain" onClick={() => { setMode('login'); setNotice(''); }}>{t('Back to sign in')}</Button>
  </form></Frame>;
  return <Frame title={t('Sign in')}><form className="stack" onSubmit={f.submit(signIn)}>
    {mode === 'login' ? <><Input label={t('Username')} icon="user" placeholder={t('Enter your username')} required autoFocus={wideScreen()} autoComplete="username" {...f.bind('username')} /><Input label={t('Password')} icon="lock" placeholder={t('Enter your password')} type="password" required autoComplete="current-password" {...f.bind('password')} /></>
      : <Input label={t('Authenticator code')} hint={t('Open your authenticator app and enter the 6-digit code.')} required autoFocus inputMode="numeric" autoComplete="one-time-code" {...f.bind('code')} />}
    <Alert>{f.message || (mode === 'login' && GOOGLE[google] ? t(GOOGLE[google]) : '')}</Alert>
    <Button type="submit" variant="primary" busy={f.busy} icon="in" className="go">{t('Sign in')}<Icon name="next" size={20} /></Button>
    {mode === 'login' && brand.data?.google && <GoogleButton label={t('Sign in with Google')} />}
    {mode === 'login' ? <><Button variant="plain" className="forgot" onClick={() => setMode('forgot')}>{t('Forgot password?')}</Button>{brand.data?.registration && <a className="btn" href="/register">{t('Create an account')}</a>}<AppLink /></> : <Button variant="plain" onClick={() => setMode('login')}>{t('Back')}</Button>}
  </form></Frame>;
}

export function Register() {
  const brand = useData('/branding'), known = useData(useQuery('google') ? '/auth/register' : null), g = known.data?.google;
  const f = useForm<Record<string, any>>({ employeeNo: '', fullName: null, phone: '', email: '', password: '', again: '' }), [number, setNumber] = useState(''), [mailed, setMailed] = useState('');
  const send = async (v: Record<string, any>) => {
    if (!g && v.password !== v.again) throw new ApiError(422, '', say('The passwords do not match.'));
    setMailed(g ? g.email : v.email?.trim() ?? '');
    setNumber((await api.post('/auth/register', { employeeNo: v.employeeNo, fullName: v.fullName ?? g?.name ?? '', phone: v.phone, email: g ? null : v.email?.trim() || null, google: !!g, password: g ? null : v.password })).reference);
  };
  if (number) return <Frame title={t('Request sent')}><Alert tone="ok">{t('HR or an administrator will check your request. You can sign in after they approve it.')}</Alert>
    <div><div className="muted small">{t('Your request number')}</div><strong className="num big-no">{number}</strong></div><p>{t('HR may ask for this number. Write it down.')}</p>{mailed && <p>{t('We will also email {email} when your account is ready.', { email: mailed })}</p>}
    <p>{g ? t('Then choose Sign in with Google.') : t('Your username will be your employee number.')}</p><a className="btn" href="/login">{t('Back to sign in')}</a></Frame>;
  if (brand.data?.registration === false) return <Frame title={t('Create an account')}><Alert tone="info">{t('Registration is closed. Ask HR for an account.')}</Alert><a className="btn" href="/login">{t('Back to sign in')}</a></Frame>;
  return <Frame long title={t('Create an account')}><form className="stack" onSubmit={f.submit(send)}>
    {g ? <Alert tone="info">{t('Google account: {email}. Already have an account here? Sign in with your password and connect Google in My Profile.', { email: g.email })}</Alert> : brand.data?.google && <GoogleButton label={t('Use my Google account')} />}
    <Input label={t('Employee Number')} hint={t('It is on your company ID')} required maxLength={30} autoComplete="off" {...f.bind('employeeNo')} />
    <Input label={t('Full name')} required maxLength={120} autoComplete="name" {...f.bind('fullName')} value={f.values.fullName ?? g?.name ?? ''} />
    <Input label={t('Phone')} type="tel" required maxLength={40} autoComplete="tel" {...f.bind('phone')} />
    {!g && <Input label={t('Email')} hint={t('Leave it empty if you have none. With an email we can tell you when your account is ready.')} type="email" required={false} maxLength={200} autoComplete="email" {...f.bind('email')} />}
    {!g && <><Input label={t('Password')} hint={t('At least 12 characters')} type="password" required minLength={12} autoComplete="new-password" {...f.bind('password')} /><Input label={t('Repeat password')} type="password" required autoComplete="new-password" {...f.bind('again')} /></>}
    <Alert>{f.message}</Alert><Button type="submit" variant="primary" busy={f.busy}>{t('Send request')}</Button><a className="btn plain" href="/login">{t('Back to sign in')}</a>
  </form></Frame>;
}

export function SetPassword() {
  const f = useForm({ password: '', again: '' });
  const [done, setDone] = useState(false);
  return <Frame title={t('Set your password')}>{done ? <><Alert tone="ok">{t('Your password is set. You can sign in now.')}</Alert><a className="btn primary" href="/login">{t('Sign in')}</a></> : <form className="stack" onSubmit={f.submit(async (v) => {
    if (v.password !== v.again) throw new ApiError(422, '', say('The passwords do not match.'));
    await api.post('/auth/set-password', { token: location.hash.slice(1), password: v.password });
    history.replaceState(null, '', location.pathname);
    setDone(true);
  })}>
    <Input label={t('New password')} hint={t('At least 12 characters')} type="password" required minLength={12} autoComplete="new-password" {...f.bind('password')} />
    <Input label={t('Repeat new password')} type="password" required autoComplete="new-password" {...f.bind('again')} />
    <Alert>{f.message}</Alert><Button type="submit" variant="primary" busy={f.busy}>{t('Set password')}</Button>
  </form>}</Frame>;
}
