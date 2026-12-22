'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Confirm, Facts, Input, LinkButton, Loaded, Modal, PageHead, Pager, Panel, PassTypeLabel, Segments, Select, StatusBadge, Table, Tabs } from '@/components/ui';
import type { ApprovalItem, ApprovalRoute, Json } from '@shared/api';
import { useData } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api, qs, serverNow } from '@/services/api';
import { mark, say, t } from '@/i18n';
import { dateTime, typeName, words } from '@/utils/format';
import { itemNote, passFacts } from './passes';

/** What the same person asked for before, so it can be weighed before a decision. */
export function EarlierPasses({ passId, links }: { passId: number | string; links?: boolean }) {
  const d = useData(`/passes/${passId}/earlier`), x = d.data;
  return <Loaded of={d}>{x && (x.total ? <>
    <p className="muted small earlier-sum">{t('{recent} in the last 30 days, {total} in all', x)}</p>
    <ul className="list">{x.passes.map((p: any) => <li key={p.id}><div className="grow wrap">
      <div>{links && p.canOpen ? <Link className="no" href={`/passes/${p.id}`}>{p.passNo}</Link> : <span className="no">{p.passNo}</span>} <span className="muted small">{typeName(p.type)}</span></div>
      <div className="small">{p.reasonName}</div>
      <div className="muted small num">{p.wentAt ? <>{dateTime(p.wentAt)}{p.backAt && ` – ${dateTime(p.backAt)}`}</> : t('Planned {at}', { at: dateTime(p.startsAt) })}</div></div>
      <div className="stack" style={{ gap: 4, justifyItems: 'end' }}><StatusBadge type={p.type} status={p.status} overdue={p.overdue} />{p.late && <Badge tone="warn">{t('Came back late')}</Badge>}</div></li>)}</ul>
    {links && x.employeeId && x.total > x.passes.length && <div className="note"><Link href={`/passes?employeeId=${x.employeeId}`}>{t('See all')}</Link></div>}</> : <p className="muted small earlier-sum">{t('No earlier passes.')}</p>)}</Loaded>;
}

/** How long is left to decide, or how late the decision is. The time is the one the server counts with. */
function Due({ at }: { at: string | null }) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => { const timer = setInterval(() => setNow(serverNow()), 30_000); return () => clearInterval(timer); }, []);
  if (!at) return <span className="muted">{t('No limit')}</span>;
  const left = Math.round((new Date(at).getTime() - now) / 60_000), m = Math.abs(left), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  const span = d ? t('{d} d {h} h', { d, h }) : h ? t('{h} h {m} min', { h, m: m % 60 }) : t('{m} min', { m });
  return <div><Badge tone={left < 0 ? 'bad' : left < 60 ? 'warn' : ''}>{left < 0 ? t('Late by {span}', { span }) : t('{span} left', { span })}</Badge><div className="muted small num">{dateTime(at)}</div></div>;
}

type Decision = 'APPROVE' | 'SEND_BACK' | 'REJECT';
const DONE: Record<Decision, string> = { APPROVE: mark('{passNo} approved.'), SEND_BACK: mark('{passNo} sent back for correction.'), REJECT: mark('{passNo} rejected.') };
/** Approve, send back and reject buttons with a confirmation step. `short` leaves sending back to the full review. */
export function Decide({ id, passId, passNo, onDone, short, reviewed }: { id: number; passId: number; passNo: string; onDone: () => void; short?: boolean; reviewed?: boolean }) {
  const { toast, can } = useSession();
  const [ask, setAsk] = useState<Decision | null>(null);
  const send = async (comment: string) => {
    await api.post(`/approvals/${id}/decision`, { decision: ask, comment });
    toast(say(DONE[ask!], { passNo }));
    onDone();
  };
  const earlier = !reviewed && can('approval.decide') && <section className="earlier"><h3>{t('Earlier passes of this person')}</h3><EarlierPasses passId={passId} /></section>;
  return <span className="row">
    <Button variant="primary" onClick={() => setAsk('APPROVE')}>{t('Approve')}</Button>{!short && <Button onClick={() => setAsk('SEND_BACK')}>{t('Send back')}</Button>}<Button onClick={() => setAsk('REJECT')}>{t('Reject')}</Button>
    {ask === 'APPROVE' && <Confirm title={t('Approve {passNo}?', { passNo })} text={<>{earlier}{t('Your decision is recorded and cannot be changed.')}</>} label={t('Approve')} onConfirm={send} onClose={() => setAsk(null)} />}
    {ask === 'SEND_BACK' && <Confirm title={t('Send back {passNo}?', { passNo })} text={t('The requester can correct the request and submit it again. Every level then decides again.')} label={t('Send back')} reason={t('What has to be corrected')} onConfirm={send} onClose={() => setAsk(null)} />}
    {ask === 'REJECT' && <Confirm title={t('Reject {passNo}?', { passNo })} text={<>{earlier}{t('The requester will see your reason.')}</>} label={t('Reject')} danger reason={t('Reason for rejection')} onConfirm={send} onClose={() => setAsk(null)} />}
  </span>;
}

/** Everything needed for a decision beside the list, without leaving the inbox. */
function Review({ row, onClose, onDone }: { row: any; onClose: () => void; onDone: () => void }) {
  const d = useData(`/passes/${row.passId}`, ['passes']), p = d.data, open = p?.approvals.some((a: any) => a.id === row.id && a.canDecide);
  return <Modal side title={row.passNo} onClose={onClose}><Loaded of={d}>{p && <div className="stack">
    <div className="row"><PassTypeLabel type={p.type} /><StatusBadge type={p.type} status={p.status} overdue={p.overdue} /><span className="grow" />{open && <Due at={row.dueAt} />}</div>
    <h3 className="wrap">{p.title}</h3>
    {row.round > 1 && <Alert tone="info">{t('Corrected and submitted again. See the earlier comments below.')}</Alert>}
    <Facts items={[[t('Requested by'), p.requesterName], [t('Leaves or arrives'), dateTime(p.startsAt)], [t('Back or leaves by'), dateTime(p.returnDueAt)], ...passFacts(p)].filter(([, v]) => v) as any} />
    {p.items.length > 0 && <section><h3>{t('Items')}</h3><ul className="list">{p.items.map((i: any) => <li key={i.id}><div className="grow wrap">{i.description}<div className="muted small">{itemNote(p.type, i)}</div></div><span className="num">{i.quantity} {i.uom}</span></li>)}</ul></section>}
    {p.attachments.length > 0 && <section><h3>{t('Documents')}</h3><ul className="list">{p.attachments.map((a: any) => <li key={a.id}><a href={`/api/v1/attachments/${a.id}`} target="_blank" rel="noreferrer">{a.filename}</a></li>)}</ul></section>}
    {p.approvals.length > 1 && <section><h3>{t('Approvals')}</h3><Steps approvals={p.approvals} /></section>}
    <section className="earlier"><h3>{t('Earlier passes of this person')}</h3><EarlierPasses passId={row.passId} /></section>
    <div className="decide-bar"><Link href={`/passes/${row.passId}`}>{t('Open the full pass')}</Link><span className="grow" />{open ? <Decide id={row.id} passId={row.passId} passNo={row.passNo} reviewed onDone={onDone} /> : <span className="muted">{t('This request no longer waits for you.')}</span>}</div>
  </div>}</Loaded></Modal>;
}

const MARKS: Record<string, [string, string]> = { APPROVED: ['ok', '✓'], REJECTED: ['bad', '✕'], SENT_BACK: ['warn', '↩'], PENDING: ['warn', ''] };
/** The approval steps in order. After a correction the earlier round stays above the new one. */
export function Steps({ approvals }: { approvals: any[] }) {
  const rounds = approvals.at(-1)?.round ?? 1;
  return <ol className="steps">{approvals.map((a, i) => <li key={a.id}><span className={`mark ${MARKS[a.status]?.[0] ?? ''}`}>{MARKS[a.status]?.[1] || i + 1}</span>
    <div className="wrap"><strong>{a.name}</strong>{rounds > 1 && <span className="muted small"> {t('Round {n}', { n: a.round })}</span>}
      <div className="small">{a.decidedBy ? t('{status} by {decidedBy}{onBehalfOf}', { status: a.status === 'SENT_BACK' ? t('Sent back') : words(a.status), decidedBy: a.decidedBy, onBehalfOf: a.onBehalfOf ? ' ' + t('for {onBehalfOf}', { onBehalfOf: a.onBehalfOf }) : '' }) : a.status === 'VOID' ? t('Not needed') : `${a.status === 'PENDING' ? t('Waiting for') : t('Next')}: ${a.assignees?.join(', ')}`}</div>
      {a.comment && <div className="small">“{a.comment}”</div>}{a.escalatedAt && a.status === 'PENDING' && <div className="small">{t('Passed on {at} because no one decided', { at: dateTime(a.escalatedAt) })}</div>}
      <div className="muted small">{dateTime(a.decidedAt)}</div></div></li>)}</ol>;
}

/** Who would decide a request, shown before it is submitted. The server checks again on submit. */
export function ApprovalRoute({ type, employeeId, hostEmployeeId }: { type: string; employeeId?: number | null; hostEmployeeId?: number | null }) {
  const ready = type === 'VISITOR' ? hostEmployeeId : type === 'EMPLOYEE' ? employeeId : true;
  const d = useData<ApprovalRoute>(ready ? `/approval-route${qs({ type, ...(type === 'EMPLOYEE' && { employeeId }), ...(type === 'VISITOR' && { hostEmployeeId }) })}` : null);
  if (!ready) return <p className="muted small">{t('Choose the person to meet to see who will approve.')}</p>;
  if (d.error) return <Alert tone="warn">{d.error.message}</Alert>;
  if (!d.data) return <p className="muted small">{t('Loading')}</p>;
  const none = d.data.steps.filter((s) => !s.people.length);
  return <div className="stack" aria-busy={d.loading}><ol className="steps">{d.data.steps.map((s, i) => <li key={i}><span className={`mark ${s.people.length ? '' : 'bad'}`}>{i + 1}</span>
    <div className="wrap"><strong>{s.name}</strong><div className="small">{s.people.join(', ') || t('Nobody available')}</div></div></li>)}</ol>
    {none.length > 0 && <Alert tone="warn">{t('This request cannot be submitted yet, because a step has nobody to approve it. Save it as a draft and ask an administrator to check the approvers.')}</Alert>}</div>;
}

export function PendingApprovals({ pageSize = 20 }: { pageSize?: number }) {
  const full = pageSize > 5;
  const [q, setQ] = useState<Record<string, string>>({}), [text, setText] = useState(''), [page, setPage] = useState(1), [review, setReview] = useState<Json<ApprovalItem> | null>(null);
  const set = (patch: Record<string, string>) => { setQ((x) => ({ ...x, ...patch })); setPage(1); };
  useEffect(() => { const timer = setTimeout(() => { setQ((x) => ((x.q ?? '') === text.trim() ? x : { ...x, q: text.trim() })); setPage(1); }, 300); return () => clearTimeout(timer); }, [text]);
  const a = useData<Json<ApprovalItem>[]>(`/approvals${qs({ ...q, page, pageSize })}`, ['passes'], true), n = a.meta?.counts;
  const filtered = !!(q.q || q.type || q.departmentId || q.show);
  return <Loaded of={a}>
    {full && <div className="filters">
      <Segments label={t('Show')} show value={q.show ?? ''} onChange={(show) => set({ show })} options={[['', t('All ({n})', { n: n?.all ?? 0 })], ['late', t('Late ({n})', { n: n?.late ?? 0 })], ['escalated', t('Passed on to me ({n})', { n: n?.escalated ?? 0 })]]} />
      <Input wide label={t('Search')} icon="search" type="search" maxLength={100} placeholder={t('Pass, name or purpose')} value={text} onChange={(e) => setText(e.target.value)} />
      {(a.meta?.types?.length > 1 || q.type) && <Select label={t('Type')} empty={t('All')} options={(a.meta?.types ?? []).map((x: string) => [x, typeName(x)])} value={q.type ?? ''} onChange={(e) => set({ type: e.target.value })} />}
      {(a.meta?.departments?.length > 1 || q.departmentId) && <Select label={t('Department')} empty={t('All')} options={(a.meta?.departments ?? []).map((x: any) => [x.id, x.name])} value={q.departmentId ?? ''} onChange={(e) => set({ departmentId: e.target.value })} />}
      <Select label={t('Order')} options={[['due', t('Most urgent first')], ['starts', t('Earliest start first')], ['oldest', t('Waiting longest first')]]} value={q.sort ?? 'due'} onChange={(e) => set({ sort: e.target.value })} />
    </div>}
    <Table caption={t('Requests waiting for your decision')} rows={a.data ?? []} busy={a.loading} empty={filtered ? t('No waiting requests match these filters.') : t('No requests are waiting for you.')} columns={[
    { label: t('Pass'), render: (r) => <div><Link className="no num" href={`/passes/${r.passId}`}>{r.passNo}</Link>{r.round > 1 && <div><Badge tone="info">{t('Corrected')}</Badge></div>}{r.escalatedAt && <div><Badge tone="warn">{t('Passed on')}</Badge></div>}</div> },
    { label: t('For'), render: (r) => <div>{r.title}<div className="muted small">{words(r.type)}, {r.departmentName}</div></div> },
    { label: t('Reason'), render: (r) => <div>{r.reasonName}<div className="muted small wrap">{r.purpose}</div></div> },
    { label: t('When'), render: (r) => <div className="num">{dateTime(r.startsAt)}{r.returnDueAt && <div className="muted small">{t('Back {returnDueAt}', { returnDueAt: dateTime(r.returnDueAt) })}</div>}</div> },
    { label: t('Decide by'), render: (r) => <Due at={r.dueAt ?? null} /> },
    { label: '', render: (r) => <span className="row row-actions"><Button onClick={() => setReview(r)}>{t('Review')}</Button><Decide short id={r.id} passId={r.passId} passNo={r.passNo} onDone={a.reload} /></span> },
  ]} />{full && <Pager meta={a.meta} onPage={setPage} />}
    {review && <Review row={review} onClose={() => setReview(null)} onDone={() => { setReview(null); a.reload(); }} />}</Loaded>;
}

function Decided() {
  const [page, setPage] = useState(1);
  const a = useData<Json<ApprovalItem>[]>(`/approvals?view=decided&page=${page}`);
  return <Loaded of={a}><Table caption={t('Your past decisions')} rows={a.data ?? []} busy={a.loading} empty={t('You have not decided any requests yet.')} columns={[
    { label: t('Pass'), render: (r) => (r.passStatus === 'DRAFT' ? r.passNo : <Link href={`/passes/${r.passId}`}>{r.passNo}</Link>) },
    { label: t('For'), render: (r) => r.title }, { label: t('Step'), render: (r) => r.stepName },
    { label: t('Decision'), render: (r) => <Badge tone={r.status === 'APPROVED' ? 'ok' : r.status === 'SENT_BACK' ? 'warn' : 'bad'}>{words(r.status)}</Badge> },
    { label: t('Comment'), render: (r) => r.comment }, { label: t('Decided'), render: (r) => dateTime(r.decidedAt) },
  ]} /><Pager meta={a.meta} onPage={setPage} /></Loaded>;
}

export function Approvals() {
  const { can } = useSession();
  const [tab, setTab] = useState<'pending' | 'decided'>('pending');
  return <><PageHead title={t('Approvals')}>{can('approval.decide') && <LinkButton href="/profile#delegate">{t('Let someone approve for me')}</LinkButton>}</PageHead><Panel><Tabs label={t('Approvals')} value={tab} onChange={setTab} items={[['pending', t('Waiting for me')], ['decided', t('My decisions')]]} />{tab === 'pending' ? <PendingApprovals /> : <Decided />}</Panel></>;
}
