'use client';
import Link from 'next/link';
import type { Dashboard as Answer, Json, NextStep, NextStepKind } from '@shared/api';
import { Bars, Columns } from '@/components/charts';
import { Icon, TYPE_ICON, type IconName } from '@/components/icons';
import { Badge, LinkButton, Loaded, PageHead, Panel, PassTypeLabel, StatusBadge } from '@/components/ui';
import { useData } from '@/hooks/data';
import { mark, t } from '@/i18n';
import { useSession } from '@/providers/session';
import { dateTime, typeName } from '@/utils/format';
import { PendingApprovals } from './approvals';
import { useCreatable } from './pass-form';
import { PassTable } from './passes';

const SECURITY_EVENTS: Record<string, string> = {
  'auth.login_failed': mark('Failed sign-in'), 'gate.verify_refused': mark('Refused at the gate'), 'pass.revoked': mark('Pass revoked'),
  'user.status': mark('Account status changed'), 'user.reset_link': mark('Password link sent'), 'role.update': mark('Role changed'),
};

const Stat = ({ n, label, href, late, icon }: { n: number; label: string; href?: string; late?: boolean; icon: IconName }) => {
  const body = <><Icon name={icon} size={20} /><b className="num">{n.toLocaleString('en', { maximumFractionDigits: 1 })}</b><span>{label}</span></>, cls = late && n > 0 ? 'late' : '';
  return href ? <Link href={href} className={cls}>{body}</Link> : <div className={cls}>{body}</div>;
};

/** What the person has to do, in words that say what to do. */
const NEXT: Record<NextStepKind, { icon: IconName; text: string; act: string; tone?: 'bad' | 'warn' }> = {
  OVERDUE: { icon: 'alert', text: mark('The return is late. It was due {at}.'), act: mark('Open'), tone: 'bad' },
  SENT_BACK: { icon: 'loop', text: mark('Sent back for correction: {note}'), act: mark('Correct'), tone: 'warn' },
  DUE_SOON: { icon: 'clock', text: mark('The return is due by {at}.'), act: mark('Open'), tone: 'warn' },
  ACKNOWLEDGE: { icon: 'bell', text: mark('Read this guardroom record and confirm it.'), act: mark('Open') },
  APPROVER_LATE: { icon: 'clock', text: mark('The approver has not answered yet. An answer was expected by {at}.'), act: mark('Open') },
  UNFINISHED: { icon: 'log', text: mark('You started a request on {at} and did not finish it.'), act: mark('Continue') },
  DRAFT: { icon: 'log', text: mark('This draft is not submitted yet.'), act: mark('Finish') },
};
function NextSteps({ steps }: { steps: Json<NextStep>[] }) {
  if (!steps.length) return null;
  return <Panel title={t('What to do next')}><ul className="list">{steps.map((s) => { const n = NEXT[s.kind];
    return <li key={s.kind + s.type + s.passId}><span className="tile" data-type={s.type}><Icon name={n.icon} size={16} /></span><div className="grow wrap"><strong>{s.passNo ?? typeName(s.type)}</strong>{s.title && <span className="muted"> {s.title}</span>}<div className={`small ${n.tone === 'bad' ? 'err' : 'muted'}`}>{t(n.text, { at: dateTime(s.at), note: s.note ?? '' })}</div></div>
      <LinkButton href={!s.passId ? `/passes/new?type=${s.type}` : s.kind === 'SENT_BACK' ? `/passes/${s.passId}/edit` : `/passes/${s.passId}`}>{t(n.act)}</LinkButton></li>; })}</ul></Panel>;
}

export function Dashboard() {
  const { user, can, settings } = useSession();
  const scan = can('gate.record') && settings.gateMovements, types = useCreatable();
  const d = useData<Json<Answer>>('/dashboard', ['passes', 'movements', 'incidents'], true);
  const mine = useData<any[]>('/passes?mine=true&pageSize=6', ['passes', 'movements'], true);
  const { data } = d, p = data?.passes, f = data?.flow;
  const usable = mine.data?.filter((x) => (x.status === 'ISSUED' || x.status === 'ACTIVE') && x.type !== 'TEMPORARY_GUARDROOM') ?? [];
  const typeStat = (icon: IconName, type: string, label: string, facts: [string, number, boolean?][]) => <Link className="flow" href={`/passes?type=${type}`}><span className="row"><span className="tile" data-type={type}><Icon name={icon} size={16} /></span><strong>{label}</strong></span>
    <dl>{facts.map(([l, n, late]) => <div key={l} className={late && n > 0 ? 'late' : ''}><dt>{l}</dt><dd className="num">{n.toLocaleString('en', { maximumFractionDigits: 1 })}</dd></div>)}</dl></Link>;
  return <>
    <div className="hello"><PageHead title={t('Hello, {displayName}', { displayName: user.displayName })}>
      {scan && <LinkButton href="/gate" variant="primary" icon="scan">{t('Scan a pass')}</LinkButton>}
      {types.length > 0 && <LinkButton href="/passes/new" variant={scan ? '' : 'primary'} icon="plus">{t('New gate pass')}</LinkButton>}
    </PageHead>{data && <p>{data.approvals.pending > 0 ? <Link href="/approvals">{t('{n} requests are waiting for your decision.', { n: data.approvals.pending })}</Link> : data.next.length > 0 ? t('The list below shows what to do next.') : usable.length > 0 ? t('Your gate pass is ready to use.') : t('Nothing is waiting for you.')}</p>}</div>
    <Loaded of={d}>{data && <div className="stack">
      <NextSteps steps={data.next} />
      {usable.length > 0 && <section aria-label={t('Show at the gate')} className="ready">{usable.slice(0, 3).map((x) => <Link key={x.id} href={`/passes/${x.id}`} className="slip plain" data-type={x.type}><div className="slip-main"><div className="row"><PassTypeLabel type={x.type} /><span className="grow" /><StatusBadge type={x.type} status={x.status} overdue={x.overdue} /></div><h2>{x.passNo}</h2><div className="muted small">{x.reasonName}, {dateTime(x.startsAt)}</div><span className="show"><Icon name="scan" size={16} />{t('Show at the gate')}</span></div></Link>)}</section>}
      {types.length > 1 && <nav className="quick" aria-label={t('New gate pass')}>{types.map((k) => <Link key={k} href={`/passes/new?type=${k}`}><span className="tile" data-type={k}><Icon name={TYPE_ICON[k]} size={18} /></span>{typeName(k)}</Link>)}</nav>}
      {p && <div className="stats">
        <Stat icon="clock" n={p.pending} label={t('Awaiting approval')} href="/passes?status=PENDING" /><Stat icon="check" n={p.issued} label={t('Ready to use')} href="/passes?status=ISSUED" />
        <Stat icon="out" n={p.outside} label={t('Employees outside')} href="/passes?status=ACTIVE&type=EMPLOYEE" /><Stat icon="badge" n={p.visitors} label={t('Visitors inside')} href="/passes?status=ACTIVE&type=VISITOR" />
        <Stat icon="alert" n={p.overdue} label={t('Overdue returns')} href="/passes?status=OVERDUE" late /><Stat icon="check" n={p.approved30d} label={t('Approved, 30 days')} /><Stat icon="x" n={p.rejected30d} label={t('Rejected, 30 days')} href="/passes?status=REJECTED" />
      </div>}
      {!p && <div className="stats"><Stat icon="clock" n={data.mine.pending} label={t('Awaiting approval')} href="/passes?mine=true&status=PENDING" /><Stat icon="check" n={data.mine.issued} label={t('Ready to use')} href="/passes?mine=true&status=ISSUED" /><Stat icon="loop" n={data.mine.active} label={t('In progress')} href="/passes?mine=true&status=ACTIVE" /><Stat icon="log" n={data.mine.drafts} label={t('Drafts')} href="/passes?mine=true&status=DRAFT" /></div>}
      {f && <Panel title={t('Vehicles and goods, 30 days')}><div className="flows">
        {typeStat('truck', 'VEHICLE', t('Vehicles'), [[t('Company vehicles outside'), f.companyOut], [t('Hired vehicles on a journey'), f.hiredOut], [t('Journeys completed'), f.journeysDone]])}
        {typeStat('chart', 'VEHICLE', t('Distance (km)'), [[t('Company vehicles'), f.companyKm], [t('Hired vehicles'), f.hiredKm]])}
        {typeStat('loop', 'RETURNABLE', t('Returnable'), [[t('Items still out'), f.itemsOut], [t('Returns overdue'), f.returnsLate, true]])}
        {typeStat('box', 'NON_RETURNABLE', t('Goods sent out'), [[t('Non-returnable'), f.nonReturnable], [t('Shipments'), f.shipments]])}
        {typeStat('scale', 'SCRAP_SELLING', t('Scrap'), [[t('Collections'), f.scrap], ...(f.scrapValue !== undefined ? [[t('Sale value'), f.scrapValue] as [string, number]] : [])])}</div></Panel>}
      {data.admin && <div className="stats">
        <Stat icon="user" n={data.admin.users} label={t('Active users')} href={can('user.manage') ? '/users' : undefined} /><Stat icon="users" n={data.admin.employees} label={t('Employees')} href={can('employee.view') ? '/employees' : undefined} /><Stat icon="building" n={data.admin.departments} label={t('Departments')} href="/departments" />
        <Stat icon="gate" n={data.admin.gates} label={t('Active gates')} href="/gates" /><Stat icon="alert" n={data.admin.openIncidents} label={t('Open incidents')} href="/incidents" late />
      </div>}
      <div className="split">
        <div className="stack">
          {data.approvals.pending > 0 && <Panel title={t('Waiting for your decision')} action={<Link href="/approvals">{t('See all')}</Link>}><PendingApprovals pageSize={5} /></Panel>}
          {data.trend && <Panel title={t('Gate movements, last 14 days')}><div className="body"><Columns rows={data.trend} x="day" label={t('Entries and exits per day')} series={[{ key: 'entries', label: t('Entries') }, { key: 'exits', label: t('Exits') }]} /></div></Panel>}
          {types.length > 0 && <Panel title={t('My recent passes')} action={<Link href="/passes?mine=true">{t('See all')}</Link>}><Loaded of={mine}><PassTable rows={mine.data ?? []} short /></Loaded></Panel>}
        </div>
        <div className="stack">
          {data.guardroom.length > 0 && <Panel title={t('Guardroom records')} action={<Link href="/passes?type=TEMPORARY_GUARDROOM">{t('See all')}</Link>}><ul className="list">{data.guardroom.map((x) => <li key={x.id}><div className="grow"><Link href={`/passes/${x.id}`}>{x.title}</Link><div className="muted small">{x.gateName}, {dateTime(x.createdAt)}</div></div>{x.mine && !x.seen && <Badge tone="info">{t('New')}</Badge>}</li>)}</ul><p className="note small muted">{t('Notification Only')}. {t('No Approval Required')}.</p></Panel>}
          {!!data.byType?.length && <Panel title={t('Passes by type, 30 days')}><div className="body"><Bars rows={data.byType.map((r) => ({ ...r, type: typeName(r.type) }))} x="type" series={[{ key: 'n', label: t('Passes') }]} /></div></Panel>}
          {data.security && <Panel title={t('Security events')} action={<Link href="/audit">{t('Audit log')}</Link>}><ul className="list">{data.security.map((s) => <li key={s.id}><div className="grow">{t(SECURITY_EVENTS[s.action])}<div className="muted small">{s.actorName ?? t('Unknown user')}, {dateTime(s.createdAt)}</div></div></li>)}{!data.security.length && <li>{t('No security events recorded.')}</li>}</ul></Panel>}
        </div>
      </div>
    </div>}</Loaded>
  </>;
}
