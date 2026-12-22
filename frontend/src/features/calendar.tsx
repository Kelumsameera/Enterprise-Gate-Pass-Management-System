'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ALL_TYPES } from '@shared/domain';
import { Icon, TYPE_ICON } from '@/components/icons';
import { Button, Checkbox, Empty, IconButton, LinkButton, Loaded, PageHead, Pager, Panel, Select, StatusBadge } from '@/components/ui';
import { useData } from '@/hooks/data';
import { mark, t } from '@/i18n';
import { qs } from '@/services/api';
import { localDate, timeOnly, typeName } from '@/utils/format';
import { useCreatable } from './pass-form';

const MONTHS = [mark('January'), mark('February'), mark('March'), mark('April'), mark('May'), mark('June'), mark('July'), mark('August'), mark('September'), mark('October'), mark('November'), mark('December')];
const WEEK = [mark('Mon'), mark('Tue'), mark('Wed'), mark('Thu'), mark('Fri'), mark('Sat'), mark('Sun')];
/** Days are plain YYYY-MM-DD texts of the factory's calendar, so the device's time zone never moves them. */
const add = (day: string, n: number) => { const d = new Date(day + 'T00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const addMonth = (day: string, n: number) => new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 10);
const isDay = (s?: string): s is string => !!s && /^20\d\d-\d\d-\d\d$/.test(s) && add(s, 0) === s;
const named = (day: string) => `${+day.slice(8)} ${t(MONTHS[+day.slice(5, 7) - 1])} ${day.slice(0, 4)}`;
/** Always six weeks, from Monday, so the page does not jump between months. */
function weeks(day: string) {
  const first = day.slice(0, 8) + '01', start = add(first, -((new Date(first + 'T00:00Z').getUTCDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => add(start, i));
}
interface Count { day: string; type: string; n: number; overdue: number }

export function Calendar() {
  const router = useRouter(), f = Object.fromEntries(useSearchParams()) as Record<string, string>, create = useCreatable().length > 0;
  const today = localDate(), day = isDay(f.day) ? f.day : today, days = weeks(day), only = { type: f.type, mine: f.mine };
  const set = (patch: Record<string, unknown>) => router.replace('/calendar' + qs({ ...f, page: '', ...patch }), { scroll: false });
  const counts = useData<Count[]>('/calendar' + qs({ ...only, from: days[0], to: days[41] }), ['passes', 'movements'], true);
  const list = useData<any[]>('/passes' + qs({ ...only, from: day, to: day, sort: 'starts', page: f.page }), ['passes', 'movements'], true);
  const byDay: Record<string, Count[]> = {};
  for (const x of counts.data ?? []) (byDay[x.day] ??= []).push(x);
  return <><PageHead title={t('Calendar')}>{create && <LinkButton href="/passes/new" variant="primary" icon="plus">{t('New gate pass')}</LinkButton>}</PageHead>
    <div className="split">
      <Panel><div className="cal-head"><h2 aria-live="polite">{t(MONTHS[+day.slice(5, 7) - 1])} {day.slice(0, 4)}</h2>
        <IconButton label={t('Previous month')} icon="back" onClick={() => set({ day: addMonth(day, -1) })} /><Button onClick={() => set({ day: '' })}>{t('Today')}</Button><IconButton label={t('Next month')} icon="forward" onClick={() => set({ day: addMonth(day, 1) })} /></div>
        <div className="filters"><Select label={t('Type')} empty={t('All types')} options={ALL_TYPES.map((k) => [k, typeName(k)])} value={f.type ?? ''} onChange={(e) => set({ type: e.target.value })} />
          <Checkbox label={t('Only mine')} checked={f.mine === 'true'} onChange={(e) => set({ mine: e.target.checked ? 'true' : '' })} /></div>
        <Loaded of={counts}><div className="cal" aria-busy={counts.loading}>
          {WEEK.map((w) => <span key={w} className="cal-week" aria-hidden="true">{t(w)}</span>)}
          {days.map((d) => { const found = byDay[d] ?? [], n = found.reduce((sum, x) => sum + x.n, 0), late = found.some((x) => x.overdue > 0); return (
            <button key={d} type="button" className={`cal-day ${d.slice(0, 7) === day.slice(0, 7) ? '' : 'other'}`} aria-pressed={d === day} aria-current={d === today ? 'date' : undefined} onClick={() => set({ day: d })}>
              <span className="sr">{named(d)}: {t('{n} gate passes', { n })}{late && `, ${t('Overdue')}`}</span>
              <span className="cal-no num" aria-hidden="true">{+d.slice(8)}</span>
              {n > 0 && <span className={`cal-sum num ${late ? 'late' : ''}`} aria-hidden="true">{n}</span>}
              <span className="cal-types" aria-hidden="true">{found.slice(0, 3).map((x) => <span key={x.type} className="tile" data-type={x.type}><Icon name={TYPE_ICON[x.type] ?? 'pass'} size={13} />{x.n}</span>)}</span>
            </button>); })}
        </div></Loaded></Panel>
      <Panel title={named(day)}><Loaded of={list}>{list.data?.length ? <ul className="list cal-list" aria-busy={list.loading}>{list.data.map((p) => <li key={p.id}>
        <span className="tile" data-type={p.type}><Icon name={TYPE_ICON[p.type] ?? 'pass'} size={14} /></span>
        <div className="grow wrap"><Link className="no num cal-link" href={`/passes/${p.id}`}>{p.passNo}</Link><div>{p.title}</div><div className="muted small num">{timeOnly(p.startsAt)}, {p.reasonName}</div></div>
        <StatusBadge type={p.type} status={p.status} overdue={p.overdue} /></li>)}</ul> : <Empty>{t('No gate passes on this day.')}</Empty>}
        <Pager meta={list.meta} onPage={(page) => set({ page })} /></Loaded></Panel>
    </div></>;
}
