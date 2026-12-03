'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Badge, Button, Confirm, LinkButton, Loaded, PageHead, Pager, Panel, StatusBadge, Table, Tabs } from '@/components/ui';
import { useData } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api } from '@/services/api';
import { mark, say, t } from '@/i18n';
import { dateTime, typeName, words } from '@/utils/format';

/** What the same person asked for before, so it can be weighed before a decision. */
export function EarlierPasses({ passId, links }: { passId: number | string; links?: boolean }) {
  const d = useData(`/passes/${passId}/earlier`), x = d.data;
  return <Loaded of={d}>{x && (x.total ? <>
    <p className="muted small earlier-sum">{t('{recent} in the last 30 days, {total} in all', x)}</p>
    <ul className="list">{x.passes.map((p: any) => <li key={p.id}><div className="grow wrap">
      <div>{links && p.canOpen ? <Link className="no" href={`/passes/${p.id}`}>{p.passNo}</Link> : <span className="no">{p.passNo}</span>} <span className="muted small">{typeName(p.type)}</span></div>
      <div className="small">{p.reasonName}</div>
      <div className="muted small num">{p.wentAt ? <>{dateTime(p.wentAt)}{p.backAt && ` – ${dateTime(p.backAt)}`}</> : t('Planned {at}', { at: dateTime(p.startsAt) })}</div></div>
      <div className="stack" style={{ gap: 4, justifyItems: 'end' }}><StatusBadge status={p.status} overdue={p.overdue} />{p.late && <Badge tone="warn">{t('Came back late')}</Badge>}</div></li>)}</ul>
    {links && x.employeeId && x.total > x.passes.length && <div className="note"><Link href={`/passes?employeeId=${x.employeeId}`}>{t('See all')}</Link></div>}</> : <p className="muted small earlier-sum">{t('No earlier passes.')}</p>)}</Loaded>;
}

/** Approve and reject buttons with a confirmation step. */
export function Decide({ id, passId, passNo, onDone }: { id: number; passId: number; passNo: string; onDone: () => void }) {
  const { toast, can } = useSession();
  const [ask, setAsk] = useState<'APPROVE' | 'REJECT' | null>(null);
  const send = async (comment: string) => {
    await api.post(`/approvals/${id}/decision`, { decision: ask, comment });
    toast(say(ask === 'APPROVE' ? mark('{passNo} approved.') : mark('{passNo} rejected.'), { passNo }));
    onDone();
  };
  const earlier = can('approval.decide') && <section className="earlier"><h3>{t('Earlier passes of this person')}</h3><EarlierPasses passId={passId} /></section>;
  return <span className="row" style={{ flexWrap: 'nowrap' }}>
    <Button variant="primary" onClick={() => setAsk('APPROVE')}>{t('Approve')}</Button><Button onClick={() => setAsk('REJECT')}>{t('Reject')}</Button>
    {ask === 'APPROVE' && <Confirm title={t('Approve {passNo}?', { passNo })} text={<>{earlier}{t('Your decision is recorded and cannot be changed.')}</>} label={t('Approve')} onConfirm={send} onClose={() => setAsk(null)} />}
    {ask === 'REJECT' && <Confirm title={t('Reject {passNo}?', { passNo })} text={<>{earlier}{t('The requester will see your reason.')}</>} label={t('Reject')} danger reason={t('Reason for rejection')} onConfirm={send} onClose={() => setAsk(null)} />}
  </span>;
}

export function PendingApprovals({ pageSize = 20 }: { pageSize?: number }) {
  const [page, setPage] = useState(1);
  const a = useData<any[]>(`/approvals?page=${page}&pageSize=${pageSize}`, ['passes']);
  return <Loaded of={a}><Table caption={t('Requests waiting for your decision')} rows={a.data ?? []} busy={a.loading} empty={t('No requests are waiting for you.')} columns={[
    { label: t('Pass'), render: (r) => <Link href={`/passes/${r.passId}`}>{r.passNo}</Link> },
    { label: t('For'), render: (r) => <div>{r.title}<div className="muted small">{words(r.type)}, {r.departmentName}</div></div> },
    { label: t('Reason'), render: (r) => <div>{r.reasonName}<div className="muted small wrap">{r.purpose}</div></div> },
    { label: t('When'), render: (r) => <div className="num">{dateTime(r.startsAt)}{r.returnDueAt && <div className="muted small">{t('Back {returnDueAt}', { returnDueAt: dateTime(r.returnDueAt) })}</div>}</div> },
    { label: '', render: (r) => <Decide id={r.id} passId={r.passId} passNo={r.passNo} onDone={a.reload} /> },
  ]} />{pageSize > 5 && <Pager meta={a.meta} onPage={setPage} />}</Loaded>;
}

function Decided() {
  const [page, setPage] = useState(1);
  const a = useData<any[]>(`/approvals?view=decided&page=${page}`);
  return <Loaded of={a}><Table caption={t('Your past decisions')} rows={a.data ?? []} busy={a.loading} empty={t('You have not decided any requests yet.')} columns={[
    { label: t('Pass'), render: (r) => <Link href={`/passes/${r.passId}`}>{r.passNo}</Link> },
    { label: t('For'), render: (r) => r.title }, { label: t('Step'), render: (r) => r.stepName },
    { label: t('Decision'), render: (r) => <Badge tone={r.status === 'APPROVED' ? 'ok' : 'bad'}>{words(r.status)}</Badge> },
    { label: t('Comment'), render: (r) => r.comment }, { label: t('Decided'), render: (r) => dateTime(r.decidedAt) },
  ]} /><Pager meta={a.meta} onPage={setPage} /></Loaded>;
}

export function Approvals() {
  const { can } = useSession();
  const [tab, setTab] = useState<'pending' | 'decided'>('pending');
  return <><PageHead title={t('Approvals')}>{can('approval.decide') && <LinkButton href="/profile#delegate">{t('Let someone approve for me')}</LinkButton>}</PageHead><Panel><Tabs label={t('Approvals')} value={tab} onChange={setTab} items={[['pending', t('Waiting for me')], ['decided', t('My decisions')]]} />{tab === 'pending' ? <PendingApprovals /> : <Decided />}</Panel></>;
}
