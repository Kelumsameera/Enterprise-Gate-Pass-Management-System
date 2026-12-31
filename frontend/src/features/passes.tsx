'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ALL_TYPES, distance, PASS_STATUSES, timeAway } from '@shared/domain';
import { ITEM_FIELDS } from '@shared/fields';
import { ActionForm, Journey, type Action } from '@/components/action-form';
import { Icon } from '@/components/icons';
import { Alert, Button, Checkbox, Confirm, DateInput, EmployeePicker, Facts, Input, LinkButton, Loaded, PageHead, Pager, Panel, PassTypeLabel, Select, StatusBadge, Table, type Column } from '@/components/ui';
import { useData, useNow } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api, download, qs } from '@/services/api';
import { dateTime, span, STATUS, toInput, typeName } from '@/utils/format';
import { local, say, t } from '@/i18n';
import { ApprovalRoute, Decide, EarlierPasses, Steps } from './approvals';
import { useCreatable } from './pass-form';

/** When someone really left and how long they were away. Planned times are not used for it. */
export function awayFacts(p: any, now: number): (readonly [string, any])[] {
  const a = timeAway(p, now), visit = p.firstDirection === 'IN';
  if (!a) return [];
  return [
    [visit ? t('Arrived at') : t('Left at'), <>{dateTime(a.leftAt)}{a.leftLate > 0 && <span className="muted small"> {t('{time} later than planned', { time: span(a.leftLate) })}</span>}</>],
    [visit ? t('Went out at') : t('Came back at'), dateTime(a.backAt)],
    [visit ? t('Time inside') : t('Time outside'), a.minutes !== null && <><strong>{span(a.minutes)}</strong>{a.running && <span className="muted small"> {t('until now')}</span>}</>],
    [t('Approved time'), a.planned !== null && span(a.planned)],
    [t('Over the approved time'), a.planned !== null && a.minutes !== null && a.minutes > a.planned && <span className="err">{span(a.minutes - a.planned)}</span>],
    [t('Later than the return time'), a.backLate > 0 && <span className="err">{span(a.backLate)}</span>],
  ].filter(([, v]) => v) as [string, any][];
}
function Away({ p }: { p: any }) {
  const a = timeAway(p, useNow());
  return a && <div className="num">{dateTime(a.leftAt)}{a.minutes !== null && <div className="muted small">{span(a.minutes)} {a.running && t('until now')}</div>}</div>;
}
function AwayPanel({ p }: { p: any }) {
  const facts = awayFacts(p, useNow());
  return facts.length > 0 && <Panel title={p.firstDirection === 'IN' ? t('Time inside') : t('Time outside')}><div className="body"><Facts items={facts} /></div></Panel>;
}

export function PassTable({ rows, busy, short, sort, onSort }: { rows: any[]; busy?: boolean; short?: boolean; sort?: string; onSort?: (s: string) => void }) {
  const columns: Column<any>[] = [
    { label: t('Pass'), sort: 'id', render: (r) => <Link className="no num" href={`/passes/${r.id}`}>{r.passNo}</Link> },
    { label: t('Type'), render: (r) => <PassTypeLabel type={r.type} /> },
    { label: t('For'), render: (r) => <div>{r.title}{!short && <div className="muted small">{r.departmentName}</div>}</div> },
    ...(short ? [] : [{ label: t('Reason'), render: (r: any) => r.reasonName }, { label: t('Gate'), render: (r: any) => r.gateName ?? t('Any gate') }, { label: t('Requested by'), render: (r: any) => r.requesterName }]),
    { label: t('Expected'), sort: 'starts', render: (r) => <span className="num">{dateTime(r.startsAt)}</span> },
    ...(short ? [] : [{ label: t('Actual time'), render: (r: any) => <Away p={r} /> }]),
    { label: t('Status'), render: (r) => <StatusBadge type={r.type} status={r.status} overdue={r.overdue} /> },
  ];
  const [key, dir] = sort === 'starts' ? ['starts', 'asc'] as const : ['id', sort === 'oldest' ? 'asc' : 'desc'] as const;
  return <Table caption={t('Gate passes')} columns={columns} rows={rows} busy={busy} empty={t('No gate passes match.')} sort={onSort && { key, dir }} onSort={onSort && ((k) => onSort(k === 'starts' ? 'starts' : key === 'id' && dir === 'desc' ? 'oldest' : 'newest'))} />;
}

export function Passes() {
  const params = useSearchParams(), router = useRouter(), { can } = useSession(), create = useCreatable().length > 0;
  const f = Object.fromEntries(params) as Record<string, string>;
  const list = useData<any[]>('/passes' + qs(f), ['passes', 'movements'], true);
  const departments = useData<any[]>('/departments', [], true);
  const set = (patch: Record<string, unknown>) => router.replace('/passes' + qs({ ...f, page: '', ...patch }), { scroll: false });
  const [q, setQ] = useState(f.q ?? '');
  const [seen, setSeen] = useState(f.q);
  if (seen !== f.q) { setSeen(f.q); setQ(f.q ?? ''); } // keep in step with the search in the top bar
  return <><PageHead title={t('Gate passes')}>{create && <LinkButton href="/passes/new" variant="primary" icon="plus">{t('New gate pass')}</LinkButton>}</PageHead>
    <Panel><form className="filters" onSubmit={(e) => { e.preventDefault(); set({ q }); }}>
      <Input label={t('Search')} type="search" wide placeholder={t('Pass no., name, employee no.')} value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) set({ q: '' }); }} />
      <Select label={t('Type')} empty={t('All types')} options={ALL_TYPES.map((k) => [k, typeName(k)])} value={f.type ?? ''} onChange={(e) => set({ type: e.target.value })} />
      <Select label={t('Status')} empty={t('All statuses')} options={[['PENDING', t('Any pending')], ['OVERDUE', t('Overdue')], ...(can('settings.manage') ? [['REVIEW', t('Old passes without an official type')] as const] : []), ...PASS_STATUSES.map((s) => [s, t(STATUS[s][0])] as const)]} value={f.status ?? ''} onChange={(e) => set({ status: e.target.value })} />
      <Select label={t('Department')} empty={t('All departments')} options={(departments.data ?? []).map((d) => [d.id, local(d)])} value={f.departmentId ?? ''} onChange={(e) => set({ departmentId: e.target.value })} />
      {can('approval.decide', 'pass.view.all') && <EmployeePicker label={t('Employee')} value={Number(f.employeeId) || null} onChange={(employeeId) => set({ employeeId: employeeId ?? '' })} />}
      <DateInput kind="date" label={t('From')} value={f.from ?? ''} onChange={(e) => set({ from: e.target.value })} /><DateInput kind="date" label={t('To')} value={f.to ?? ''} onChange={(e) => set({ to: e.target.value })} />
      <Checkbox label={t('Only mine')} checked={f.mine === 'true'} onChange={(e) => set({ mine: e.target.checked ? 'true' : '' })} />
      <button className="sr">{t('Search')}</button>
    </form>
    <Loaded of={list}><PassTable rows={list.data ?? []} busy={list.loading} sort={f.sort} onSort={(sort) => set({ sort })} /><Pager meta={list.meta} onPage={(page) => set({ page })} /></Loaded></Panel></>;
}

const fact = (k: string, v: unknown) => [k, v as any] as const;
/** The answers of a pass; also used at the gate. Old records keep their own fields. */
export const passFacts = (p: any) => [
  ...(p.employee ? [fact(t('Employee no.'), p.employee.employeeNo), fact(t('Designation'), p.employee.designation && t(p.employee.designation))] : []),
  ...(p.visitor ? [fact(t('Company'), p.visitor.company), fact(t('Contact'), p.visitor.contact), fact(t('Meeting'), p.visitor.hostName), fact(t('Vehicle'), p.visitor.vehicleNo), fact(t('Badge'), p.visitor.badgeNo)] : []),
  ...(p.facts ?? []).map((x: any) => fact(t(x.label), x.translate ? t(x.value) : x.value)),
  ...(p.material && !p.facts?.length ? [fact(t('Supplier or destination'), p.material.party), fact(t('Reference'), p.material.referenceNo)] : []),
  ...(p.asset && !p.facts?.length ? [fact(t('Destination'), p.asset.destination), fact(t('Responsible'), p.asset.responsibleName)] : []),
  fact(t('Department'), p.departmentName), fact(t('Reason'), p.reasonName), fact(p.type === 'VEHICLE' ? t('Journey Purpose') : t('Purpose'), p.purpose),
];
/** The smaller answers about an item, in one line. */
export const itemNote = (type: string, i: any) => (ITEM_FIELDS[type as 'SHIPMENT'] ?? []).filter((x) => !['code', 'description', 'quantity', 'uom', 'rate'].includes(x.key) && i[x.key] != null && i[x.key] !== '').map((x) => `${t(x.label)}: ${i[x.key]}`).join(', ');
const money = (n: number) => n.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** What can be done with a pass besides approving it. */
function useActions(p: any, id: string): [string, Action, boolean?][] {
  const path = `/passes/${id}`, m = p?.meter, a = p?.actions, reason = { key: 'reason', label: t('Reason'), kind: 'area' as const };
  if (!p) return [];
  const photo = { key: 'photoId', label: t('Photo of the odometer'), kind: 'photo' as const, required: false, to: `${path}/meter-photo` };
  const live = (v: any) => { const n = Number(v.reading), low = m.reset ? m.reset.after : m.start; return v.reading !== '' && n >= low ? <Journey start={m.start} end={n} distance={distance({ start: m.start, end: n, reset: m.reset })} /> : null; };
  return [
    a.acknowledge && [t('I have read this'), { title: t('Confirm that you have read this record'), text: t('This is not an approval.'), label: t('I have read this'), post: `${path}/acknowledge`, fields: [], done: say('Thank you. The guardroom can see that you read it.') }, true],
    a.completeJourney && [t('Complete journey'), { title: t('Complete journey'), text: t('Use this when the vehicle does not come back. Enter the final meter reading after it was verified.'), label: t('Confirm Journey Completion'), post: `${path}/journey-end`, fields: [{ key: 'reading', label: t('End Meter Reading'), kind: 'km' }, photo, { key: 'note', label: t('How was the reading verified?') }], note: live, done: (r: any) => say('Journey complete: {n} km.', { n: r.distance }) }, true],
    a.record && [p.status === 'RECORDED' ? t('Record movement') : t('Record return'), { title: t('Record the movement of this person'), text: t('Only when the approved guardroom procedure allows it.'), label: t('Record movement'), post: `${path}/guardroom-movement`, fields: [{ key: 'procedureFollowed', label: t('I followed the approved guardroom procedure'), kind: 'check' }, { key: 'note', label: t('Note'), required: false }], done: say('Movement recorded.') }, true],
    a.record && [t('Correct remarks'), { title: t('Correct remarks'), text: t('The earlier text stays in the history.'), label: t('Save'), post: `${path}/guardroom-correction`, start: { remarks: p.facts.find((x: any) => x.key === 'remarks')?.value ?? '' }, fields: [{ key: 'remarks', label: t('Security remarks'), kind: 'area' }, { key: 'reason', label: t('Reason for the correction') }], done: say('Remarks corrected.') }],
    a.extend && [t('Give more time'), { title: t('Give more time'), label: t('Save'), post: `${path}/extend`, start: { returnDueAt: toInput(p.returnDueAt) }, fields: [{ key: 'returnDueAt', label: t('New return date'), kind: 'when' }, reason], done: say('Return date changed.') }],
    a.close && [t('Close without return'), { title: t('Close without return'), text: t('The missing items are written down and a security incident is opened.'), label: t('Close pass'), danger: true, post: `${path}/close`, fields: [{ ...reason, label: t('What happened to the items?') }], done: say('Pass closed.') }],
    a.correctMeter && [t('Correct a meter reading'), { title: t('Correct a meter reading'), text: t('The original reading stays in the record.'), label: t('Save correction'), post: `${path}/meter-correction`, start: { which: m?.end === null ? 'start' : 'end' }, fields: [{ key: 'which', label: t('Reading'), kind: 'choice', options: [['start', t('Start Meter Reading')], ...(m?.end === null ? [] : [['end', t('End Meter Reading')] as [string, string]])] }, { key: 'reading', label: t('Correct reading'), kind: 'km' }, reason], done: say('Reading corrected.') }],
    a.correctMeter && m?.end === null && !m.reset && [t('Odometer was replaced'), { title: t('Odometer was replaced'), text: t('The distance is then counted on both odometers.'), label: t('Save'), post: `${path}/odometer-reset`, fields: [{ key: 'before', label: t('Last reading of the old odometer'), kind: 'km' }, { key: 'after', label: t('First reading of the new odometer'), kind: 'km' }, reason], done: say('Odometer change saved.') }],
    a.classify && [t('Choose official type'), { title: t('Choose official type'), text: t('The old pass keeps its number and all its records.'), label: t('Save'), post: `${path}/classify`, start: { type: 'RETURNABLE' }, fields: [{ key: 'type', label: t('Type'), kind: 'choice', options: [['RETURNABLE', typeName('RETURNABLE')], ['NON_RETURNABLE', typeName('NON_RETURNABLE')]] }], done: say('Type saved.') }, true],
    a.cancel && [t('Cancel pass'), { title: t('Cancel {passNo}?', { passNo: p.passNo }), text: t('The pass cannot be used or restored afterwards.'), label: t('Cancel pass'), danger: true, post: `${path}/cancel`, fields: p.workflowMode === 'NOTIFICATION_ONLY' ? [reason] : [], done: say('Pass cancelled.') }],
    a.revoke && [t('Revoke'), { title: t('Revoke {passNo}?', { passNo: p.passNo }), text: p.status === 'ACTIVE' ? t('This pass is in progress. Revoking closes it without a return, and the gate will refuse it. Make sure the person or items are accounted for.') : t('The gate will refuse this pass immediately.'), label: t('Revoke'), danger: true, post: `${path}/revoke`, fields: [reason], done: say('Pass revoked.') }],
  ].filter(Boolean) as [string, Action, boolean?][];
}

export function PassView({ id }: { id: string }) {
  const { toast, can } = useSession(), router = useRouter();
  const d = useData(`/passes/${id}`, ['passes', 'movements']);
  const p = d.data;
  const qr = useData(p?.actions.showQr ? `/passes/${id}/qr` : null);
  const [ask, setAsk] = useState<'rotate' | 'submit' | null>(null), [action, setAction] = useState<Action | null>(null);
  const run = (path: string, done: string) => async (reason: string) => { await api.post(`/passes/${id}/${path}`, { reason }); toast(done); d.reload(); qr.reload(); };
  const todo = p?.approvals.find((a: any) => a.canDecide), actions = useActions(p, id), m = p?.meter, notify = p?.workflowMode === 'NOTIFICATION_ONLY';
  const who = (name: string | null, at: string | null) => at && `${dateTime(at)}, ${name ?? ''}`;
  return <><PageHead title={p ? p.passNo : t('Gate pass')} crumbs={[['/passes', t('Gate passes')]]}>{p && <>
    {todo && <Decide id={todo.id} passId={p.id} passNo={p.passNo} onDone={d.reload} />}
    {p.actions.edit && <><Button onClick={() => router.push(`/passes/${id}/edit`)}>{t('Edit')}</Button><Button variant="primary" onClick={() => setAsk('submit')}>{t('Submit request')}</Button></>}
    {p.actions.duplicate && <Button icon="plus" onClick={async () => { try { const made = await api.post(`/passes/${id}/duplicate`); toast(say('A new draft was made from this pass. Check the dates before you submit it.')); router.push(`/passes/${made.id}/edit`); } catch (e) { toast((e as Error).message, 'bad'); } }}>{t('Duplicate as draft')}</Button>}
    {actions.map(([label, a, main]) => <Button key={label} variant={main ? 'primary' : a.danger && a.post.endsWith('revoke') ? 'danger' : ''} onClick={() => setAction(a)}>{label}</Button>)}</>}
  </PageHead>
  <Loaded of={d}>{p && <div className="split">
    <div className="stack">
      {p.sentBack && p.status === 'DRAFT' && <Alert tone="warn"><strong>{t('{by} sent this back for correction', { by: p.sentBack.by ?? t('An approver') })}</strong> ({dateTime(p.sentBack.at)}). “{p.sentBack.note}” {p.actions.edit && t('Edit the request, then submit it again.')}</Alert>}
      {p.closedReason && <Alert tone={p.status === 'CANCELLED' ? 'info' : 'bad'}>{p.closedReason}</Alert>}
      {notify && <Alert tone="info"><strong>{t('Notification Only')}</strong>. {t('No Approval Required')}. {t('This record informs people. It does not give permission to pass the gate.')}</Alert>}
      {/* Like the paper slip: what the pass is for on the left, the part to show at the gate on the right. */}
      <section className={`slip ${p.actions.showQr ? '' : 'plain'}`} data-type={p.type}>
        <div className="slip-main"><div className="row"><PassTypeLabel type={p.type} /><span className="grow" /><StatusBadge type={p.type} status={p.status} overdue={p.overdue} /></div>
          <h2 className="wrap">{p.title}</h2>
          <div className="slip-times"><div><span>{p.firstDirection === 'IN' ? t('Arrives') : t('Leaves')}</span><b className="num">{dateTime(p.startsAt)}</b></div>{p.returnDueAt && <div><span>{p.firstDirection === 'IN' ? t('Leaves') : t('Returns')}</span><b className="num">{dateTime(p.returnDueAt)}</b></div>}<div><span>{t('Gate')}</span><b>{p.gateName ?? t('Any active gate')}</b></div></div></div>
        {p.actions.showQr && <div className="slip-stub"><Loaded of={qr}><img className="qr" src={qr.data?.image} alt={t('QR code for {passNo}', { passNo: p.passNo })} /></Loaded>
          <span className="small">{t('Show at the gate')}</span>
          <div className="row" style={{ justifyContent: 'center' }}><Button onClick={() => download(`/passes/${id}/pdf`).catch((e) => toast(e.message, 'bad'))}>{t('Download PDF')}</Button><Button variant="plain" onClick={() => setAsk('rotate')}>{t('Replace code')}</Button></div></div>}
      </section>
      <AwayPanel p={p} />
      {(m || (p.type === 'VEHICLE' && !p.oldMileage)) && <Panel title={t('Journey')}><div className="body stack">{m ? <Journey start={m.start} end={m.end} distance={m.distance} from={who(m.startBy, m.startAt)} to={who(m.endBy, m.endAt)} /> : <p className="muted">{t('The start reading is taken when the vehicle leaves.')}</p>}
        {m?.reset && <p className="small">{t('Odometer replaced: {before} km before, {after} km after. {reason}', m.reset)}</p>}
        {m?.corrections.map((x: any, i: number) => <p key={i} className="small">{t('Corrected from {from} to {to} km by {by}: {reason}', x)}</p>)}</div></Panel>}
      {p.oldMileage && <Alert tone="info">{t('Meter readings were not recorded when this pass was used.')}</Alert>}
      <Panel title={t('Details')}><div className="body"><Facts items={[...passFacts(p), fact(t('Valid'), p.validFrom && t('{validFrom} to {validUntil}', { validFrom: dateTime(p.validFrom), validUntil: dateTime(p.validUntil) })), fact(notify ? t('Recorded by') : t('Requested by'), p.requesterName), fact(t('Issued'), dateTime(p.issuedAt)),
        fact(t('Vehicle gate pass number'), p.linkedPassId && <Link href={`/passes/${p.linkedPassId}`}>{p.vehiclePassNo}</Link>), fact(t('Sale value'), p.saleValue && money(p.saleValue))]} /></div></Panel>
      {p.items.length > 0 && <Panel title={t('Items')}><Table caption={t('Items')} rows={p.items as any[]} columns={[{ label: t('Code'), render: (i) => i.code }, { label: t('Description'), render: (i) => <div>{i.description}<div className="muted small">{itemNote(p.type, i)}</div></div> },
        { label: t('Quantity'), right: true, render: (i) => `${i.quantity} ${i.uom}` }, ...(p.items.some((i: any) => i.verifiedQty != null) ? [{ label: t('Counted at the gate'), right: true, render: (i: any) => i.verifiedQty }] : []),
        ...(p.returnRequired ? [{ label: t('Returned'), right: true, render: (i: any) => <div>{i.returnedQty}{i.damagedQty > 0 && <div className="err">{t('{n} damaged', { n: i.damagedQty })}</div>}{i.missingQty > 0 && <div className="err">{t('{n} missing', { n: i.missingQty })}</div>}</div> }] : []),
        ...(p.items.some((i: any) => i.value != null) ? [{ label: t('Value'), right: true, render: (i: any) => i.value != null && money(i.value) }] : [])]} /></Panel>}
      {p.linked.length > 0 && <Panel title={t('Goods on this vehicle')}><ul className="list">{p.linked.map((x: any) => <li key={x.id}><div className="grow"><Link href={`/passes/${x.id}`}>{x.passNo}</Link><div className="muted small">{typeName(x.type)}, {x.title}</div></div><StatusBadge type={x.type} status={x.status} /></li>)}</ul></Panel>}
      {p.movements.length > 0 && <Panel title={t('Gate movements')}><Table caption={t('Gate movements')} rows={p.movements as any[]} columns={[{ label: t('Time'), render: (x) => dateTime(x.at) }, { label: t('Movement'), render: (x) => <Direction d={x.direction} /> }, { label: t('Gate'), render: (x) => x.gate }, { label: t('Officer'), render: (x) => x.officer }, { label: t('Checked by'), render: (x) => (x.method === 'QR' ? t('QR code') : t('Manual Verification')) }, { label: t('Note'), render: (x) => x.note }]} /></Panel>}
      {p.attachments.length > 0 && <Panel title={t('Documents')}><ul className="list">{p.attachments.map((a: any) => <li key={a.id}><a href={`/api/v1/attachments/${a.id}`} target="_blank" rel="noreferrer">{a.meter ? t('Photo of the odometer') : a.filename}</a><span className="muted small">{t('{v} KB', { v: Math.ceil(a.size / 1024) })}</span></li>)}</ul></Panel>}
    </div>
    <div className="stack">
      {p.recipients && <Panel title={t('People informed')}><ul className="list">{p.recipients.map((r: any, i: number) => <li key={i}><span className="grow">{r.name}</span><span className="muted small">{r.acknowledgedAt ? t('Read {at}', { at: dateTime(r.acknowledgedAt) }) : t('Not confirmed yet')}</span></li>)}</ul></Panel>}
      {p.approvals.length > 0 && <Panel title={t('Approvals')}><div className="body"><Steps approvals={p.approvals} /></div></Panel>}
      {can('approval.decide', 'pass.view.all') && p.status !== 'DRAFT' && !notify && <Panel title={t('Earlier passes of this person')}><EarlierPasses passId={id} links /></Panel>}
      <Panel title={t('History')}><ol className="steps body">{p.history.map((h: any, i: number) => <li key={i}><span className="mark dot-mark" /><div className="wrap"><strong>{t(STATUS[h.to as keyof typeof STATUS][0])}</strong><div className="muted small">{h.actor ?? t('System')}, {dateTime(h.at)}</div></div></li>)}</ol></Panel>
    </div>
  </div>}</Loaded>
  {action && <ActionForm a={action} onClose={() => setAction(null)} onDone={(text) => { setAction(null); toast(text); d.reload(); qr.reload(); }} />}
  {ask === 'submit' && <Confirm title={t('Submit this request?')} text={<div className="stack"><p>{t('It goes to your approvers and can no longer be edited.')}</p><ApprovalRoute type={p.type} employeeId={p.employee?.employeeId} hostEmployeeId={p.visitor?.hostEmployeeId} /></div>} label={t('Submit request')} onConfirm={run('submit', say('Request submitted for approval.'))} onClose={() => setAsk(null)} />}
  {ask === 'rotate' && <Confirm title={t('Replace the QR code?')} text={t('Any printed or saved copy of the old code stops working.')} label={t('Replace code')} onConfirm={run('qr/rotate', say('QR code replaced.'))} onClose={() => setAsk(null)} />}
  </>;
}
export const Direction = ({ d }: { d: string }) => <span className={`way ${d}`}><Icon name="out" size={14} />{d === 'IN' ? t('Entry') : t('Exit')}</span>;
