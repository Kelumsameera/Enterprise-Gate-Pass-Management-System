'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { useData } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api } from '@/services/api';
import { installed } from '@/services/apps';
import { Mfa } from '@/features/profile';
import { Icon, Maker, type IconName } from './icons';
import { LanguageSwitch, mark, say, t } from '@/i18n';
import { ClearNotifications, NotificationList } from './notifications';
import { Avatar, Button, IconButton } from './ui';

/** The pages people open most are fetched whole in the background; the others only prepare their outline. */
const ahead = (href: string) => (['/', '/passes', '/passes/new', '/approvals', '/gate', '/monitor'].includes(href) ? true : undefined);
type Item = [href: string, label: string, icon: IconName, perms?: string[]];
const NAV: [string, Item[]][] = [
  ['', [['/', mark('Dashboard'), 'home'], ['/passes', mark('Gate passes'), 'pass'], ['/calendar', mark('Calendar'), 'calendar'], ['/approvals', mark('Approvals'), 'check'], ['/guide', mark('Documentation'), 'book']]],
  [mark('Gate operations'), [['/gate', mark('Scan and verify'), 'scan', ['gate.record']], ['/monitor', mark('Live monitor'), 'eye', ['gate.record', 'gate.monitor']], ['/incidents', mark('Incidents'), 'alert', ['incident.report', 'incident.manage']]]],
  [mark('Organisation'), [['/employees', mark('Employees'), 'users', ['employee.view', 'employee.manage']], ['/registrations', mark('New accounts'), 'join', ['registration.approve']], ['/departments', mark('Departments'), 'building', ['department.manage']], ['/gates', mark('Gates'), 'gate', ['gate.manage']], ['/limits', mark('Gate pass limits'), 'clock', ['limit.manage']], ['/vehicles', mark('Vehicles'), 'truck', ['vehicle.manage', 'vehicle.correct']], ['/reports', mark('Reports'), 'chart', ['report.view']]]],
  [mark('Administration'), [['/users', mark('Users and roles'), 'key', ['user.manage', 'role.manage']], ['/workflows', mark('Workflows'), 'flow', ['workflow.manage']], ['/audit', mark('Audit log'), 'log', ['audit.view']], ['/settings', mark('Settings'), 'gear', ['settings.manage', 'system.health']]]],
];

/** Shown instead of the app when the organisation requires a second step that this administrator has not set up. */
function MfaGate() {
  return <main className="main" style={{ maxWidth: 520 }}><LanguageSwitch /><h1>{t('Set up multi-factor sign-in')}</h1><p>{t('Your account has administrative rights, so a second sign-in step is required.')}</p><Mfa /></main>;
}
export function Shell({ children }: { children: ReactNode }) {
  return useSession().mfaSetupRequired ? <MfaGate /> : <AppShell>{children}</AppShell>;
}
function AppShell({ children }: { children: ReactNode }) {
  const { settings, can } = useSession();
  const path = usePathname(), router = useRouter();
  const [open, setOpen] = useState(false);
  const [narrow, setNarrow] = useState(() => localStorage.getItem('gpms-nav') === 'narrow');
  const pending = useData('/approvals?pageSize=1', ['passes']).meta?.total ?? 0;
  const gateUser = can('gate.record'); // officers work at the gate screen, which has its own large controls
  const toggle = () => {
    if (window.matchMedia('(max-width: 860px)').matches) return setOpen(!open);
    localStorage.setItem('gpms-nav', narrow ? '' : 'narrow');
    setNarrow(!narrow);
  };
  const theme = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('gpms-theme', next);
  };
  const signOut = async () => { await api.post('/auth/logout').catch(() => {}); router.replace('/login'); };
  return <div className={`shell ${narrow ? 'narrow' : ''} ${open ? 'open' : ''}`}>
    <a href="#main" className="skip">{t('Skip to content')}</a>
    <aside className="side" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
      <div className="logo"><img src={`/api/v1/branding/logo?v=${settings.logo ?? 0}`} alt="" className="logo-img" /><span className="label">{t('Gate Pass Management System')}<small>{settings.companyName}</small></span></div>
      <nav aria-label={t('Main')}>{NAV.map(([group, items]) => {
        const shown = items.filter(([href, , , p]) => (!p || can(...p)) && (settings.gateMovements || href !== '/gate'));
        return shown.length > 0 && <div key={group}>{group && <h2>{t(group)}</h2>}{shown.map(([href, name, icon]) => { const label = t(name); return (
          <Link key={href} href={href} prefetch={ahead(href)} title={narrow ? label : undefined} aria-current={(href === '/' ? path === '/' : path === href || path.startsWith(href + '/')) ? 'page' : undefined} onClick={() => setOpen(false)}>
            <Icon name={icon} /><span className="label">{label}</span>{href === '/approvals' && pending > 0 && <span className="count" aria-label={t('{pending} waiting', { pending })}>{pending}</span>}</Link>); })}</div>;
      })}</nav>
      <div className="phone"><Language /></div>
      <Maker />
    </aside>
    <button type="button" className="scrim" aria-label={t('Close menu')} onClick={() => setOpen(false)} />
    <div style={{ minWidth: 0 }}>
      <header className="top">
        <button type="button" className="btn plain icon" aria-label={t('Toggle menu')} onClick={toggle}><Icon name="menu" /></button>
        <form role="search" onSubmit={(e) => { e.preventDefault(); const q = new FormData(e.currentTarget).get('q') as string; router.push('/passes?q=' + encodeURIComponent(q)); }}>
          <input className="input" type="search" name="q" aria-label={t('Search gate passes')} placeholder={t('Search passes, people, employee no.')} />
        </form>
        <div className="row" style={{ marginLeft: 'auto', gap: 4, flexWrap: 'nowrap' }}>
          <div className="desk"><Language /></div>
          <Bell />
          <IconButton label={t('Light or dark mode')} icon="moon" onClick={theme} />
          <Account onSignOut={signOut} />
        </div>
      </header>
      <main id="main" className={`main ${gateUser ? '' : 'with-tabs'}`} tabIndex={-1}><span className="sr">{settings.companyName}</span>{children}</main>
    </div>
    {!gateUser && <BottomNav path={path} />}
  </div>;
}

/** The toggle, remembered in the account as well as on this device. */
export function Language() {
  const { toast } = useSession();
  return <LanguageSwitch onChange={(language) => void api.put('/auth/language', { language }).catch(() => toast(say('The language changed on this device only. It could not be saved to your account.'), 'warn'))} />;
}

/** Closes a menu when people leave it, press beside it or press Escape. Safari gives a pressed button no focus, so focus alone is not enough. */
function useClosing(open: boolean, setOpen: (open: boolean) => void) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const press = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', press); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', press); document.removeEventListener('keydown', key); };
  }, [open, setOpen]);
  return { ref: box, onBlur: (e: FocusEvent<HTMLElement>) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); } };
}

function Account({ onSignOut }: { onSignOut: () => void }) {
  const { user, photoId } = useSession(), [open, setOpen] = useState(false), close = () => setOpen(false);
  return <div style={{ position: 'relative' }} {...useClosing(open, setOpen)}>
    <button type="button" className="btn plain account" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}><Avatar name={user.displayName} photoId={photoId} /><span className="who"><span className="sr">{t('My account')}: </span>{user.displayName}</span></button>
    {open && <div className="panel pop menu"><div className="menu-who"><Avatar name={user.displayName} photoId={photoId} size={44} /><div className="wrap"><strong>{user.displayName}</strong><div className="muted small">{user.roles.map((r) => t(r.name)).join(', ')}</div></div></div>
      <Link href="/profile" onClick={close}><Icon name="user" />{t('My Profile')}</Link><Link href="/profile#password" onClick={close}><Icon name="key" />{t('Change password')}</Link>
      {!installed() && <a href="/download"><Icon name="download" />{t('Get the app')}</a>}
      <div className="menu-row"><Icon name="language" />{t('Language')}<span className="grow" /><Language /></div>
      <button type="button" onClick={onSignOut}><Icon name="out" />{t('Sign out')}</button></div>}
  </div>;
}

function Bell() {
  const [open, setOpen] = useState(false);
  const n = useData<any[]>('/notifications?pageSize=8', ['notifications']);
  const unread = n.meta?.unread ?? 0;
  const readAll = async () => { await api.post('/notifications/read', {}).catch(() => {}); n.reload(); };
  return <div style={{ position: 'relative' }} {...useClosing(open, setOpen)}>
    <IconButton label={unread ? t('Notifications, {unread} unread', { unread }) : t('Notifications')} icon="bell" aria-expanded={open} onClick={() => setOpen(!open)}>{unread > 0 && <span className="dot">{unread > 99 ? '99+' : unread}</span>}</IconButton>
    {open && <div className="panel pop"><header><h2>{t('Notifications')}</h2>{unread > 0 && <Button variant="plain" onClick={readAll}>{t('Mark all read')}</Button>}</header>
      <NotificationList of={n} onOpen={() => setOpen(false)} />
      <footer><Link href="/notifications" onClick={() => setOpen(false)}>{t('See all notifications')}</Link><ClearNotifications of={n} /></footer></div>}
  </div>;
}

/** Phones: the five things an employee does most, always one tap away. Hidden on wider screens by CSS. */
function BottomNav({ path }: { path: string }) {
  const n = useData<any[]>('/notifications?pageSize=1', ['notifications']), unread = n.meta?.unread ?? 0;
  const items: [string, string, IconName, boolean][] = [['/', mark('Home'), 'home', path === '/'], ['/passes', mark('My Passes'), 'pass', path === '/passes' || (path.startsWith('/passes/') && path !== '/passes/new')],
    ['/passes/new', mark('New Pass'), 'plus', path === '/passes/new'], ['/notifications', mark('Notifications'), 'bell', path.startsWith('/notifications')], ['/profile', mark('Profile'), 'user', path.startsWith('/profile')]];
  return <nav className="tabbar" aria-label={t('Quick links')}>{items.map(([href, label, icon, on]) => <Link key={href} href={href} prefetch={ahead(href)} aria-current={on ? 'page' : undefined} className={href === '/passes/new' ? 'new' : ''}>
    <span className="tab-icon"><Icon name={icon} size={22} />{href === '/notifications' && unread > 0 && <span className="dot" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}</span>
    <span>{t(label)}{href === '/notifications' && unread > 0 && <span className="sr">, {t('{unread} unread', { unread })}</span>}</span></Link>)}</nav>;
}
