'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { PASS_TYPES, vehicleKey, type PassType } from '@shared/domain';
import { applies, FIELDS, ITEM_FIELDS, scrapLine, type Field } from '@shared/fields';
import { Icon, TYPE_ICON } from '@/components/icons';
import { Alert, Badge, Button, DateInput, EmployeePicker, Empty, Input, Loaded, MultiCheck, PageHead, Panel, Segments, Select, Textarea } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api, ApiError, request } from '@/services/api';
import { local, mark, say, t } from '@/i18n';
import { ApprovalRoute } from './approvals';
import { Allowance } from './limits';
import { moved, SaveAs, TemplatePicker, useUnfinished } from './saved';
import { fromInput, num, toInput, typeName } from '@/utils/format';

const later = (m: number) => toInput(new Date(Math.ceil((Date.now() + m * 60_000) / 300_000) * 300_000));
const ABOUT: Record<PassType, string> = {
  EMPLOYEE: mark('Leave the factory during working hours, for work or for yourself.'), VEHICLE: mark('A company or hired vehicle journey, with meter readings.'),
  RETURNABLE: mark('Items that leave for a while and must come back.'), NON_RETURNABLE: mark('Items that leave for good.'),
  SCRAP_SELLING: mark('Scrap that a buyer collects, with weights and quantities.'), SHIPMENT: mark('Finished goods sent to a customer or for export.'),
  VISITOR: mark('Register someone who comes to meet you.'), TEMPORARY_GUARDROOM: mark('Write down an unplanned movement and inform the responsible people.'),
};
/** Types this person may create, in the official order. */
export function useCreatable() {
  const { can, settings } = useSession();
  return PASS_TYPES.filter((k) => settings.modules[k] && can('pass.create.' + k.toLowerCase()) && (k !== 'TEMPORARY_GUARDROOM' || settings.gateMovements));
}

export function NewPass() {
  const types = useCreatable(), chosen = useSearchParams().get('type') as PassType, type = types.length === 1 ? types[0] : types.find((k) => k === chosen);
  if (type) return <><PageHead title={typeName(type)} crumbs={[['/passes', t('Gate passes')], ['/passes/new', t('New gate pass')]]}>{types.length > 1 && <Link className="btn" href="/passes/new">{t('Choose another type')}</Link>}</PageHead>
    <div className="form">{type === 'TEMPORARY_GUARDROOM' ? <GuardroomForm /> : <PassForm key={type} type={type} />}</div></>;
  return <><PageHead title={t('New gate pass')} crumbs={[['/passes', t('Gate passes')]]} />
    {!types.length ? <Empty>{t('You do not have permission to request gate passes.')}</Empty> : <><p className="lead">{t('What do you need a pass for?')}</p>
      <ul className="types">{types.map((k) => <li key={k}><Link href={`/passes/new?type=${k}`}><span className="tile big" data-type={k}><Icon name={TYPE_ICON[k]} size={24} /></span><span className="grow"><strong>{typeName(k)}</strong><span className="muted">{t(ABOUT[k])}</span>
        {k === 'TEMPORARY_GUARDROOM' && <Badge tone="info">{t('Notification Only')}</Badge>}</span></Link></li>)}</ul></>}</>;
}
export function EditPass({ id }: { id: string }) {
  const d = useData(`/passes/${id}`);
  return <><PageHead title={d.data ? t('Edit {passNo}', { passNo: d.data.passNo }) : t('Edit')} crumbs={[['/passes', t('Gate passes')]]} /><Loaded of={d}>{d.data && (d.data.actions.edit ? <div className="form"><PassForm type={d.data.type} pass={d.data} /></div> : <Empty>{t('Only drafts can be edited.')}</Empty>)}</Loaded></>;
}

interface FieldInputProps { f: Field; value: any; error?: string; required: boolean; onChange: (v: any) => void; onVehicle?: (v: any) => void }
/** The right control for one entry of shared/fields.ts. */
function FieldInput({ f, value, error, required, onChange, onVehicle }: FieldInputProps) {
  const { settings } = useSession(), label = t(f.label), p = { label, error, required, value: value ?? '', onChange: (e: any) => onChange(e.target.value) };
  if (f.kind === 'employee') return <EmployeePicker label={label} error={error} required={required} value={value} onChange={onChange} />;
  if (f.kind === 'vehicle') return <VehicleInput {...p} onFound={onVehicle} />;
  if (f.kind === 'area') return <Textarea {...p} wide maxLength={500} rows={2} />;
  if (f.kind === 'select') return <Segments wide={f.options!.length > 2} show label={label} error={error} required={required} value={value ?? ''} onChange={onChange} options={f.options!.map(([v, l]) => [v, t(l)])} />;
  if (f.kind === 'list') return <Select {...p} empty={t('Choose')} options={settings.lists[f.list!].split('\n').map((x) => [x, t(x)])} />;
  if (f.kind === 'number') return <Input {...p} type="number" min="0" step={f.key === 'rate' ? '0.01' : '0.001'} inputMode="decimal" />;
  return <Input {...p} maxLength={200} hint={f.kind === 'private' ? t('Stored encrypted') : undefined} />;
}
/** Suggests vehicles from the vehicle list. A vehicle that is not in the list can be typed in. */
function VehicleInput({ onFound, ...p }: { label: string; error?: string; required: boolean; value: string; onChange: (e: any) => void; onFound?: (v: any) => void }) {
  const id = useId(), d = useData<any[]>(`/vehicles/lookup?q=${encodeURIComponent(p.value.slice(0, 30))}`);
  return <><Input {...p} list={id} maxLength={30} autoComplete="off" onChange={(e) => { p.onChange(e); const v = d.data?.find((x) => vehicleKey(x.registrationNo) === vehicleKey(e.target.value)); if (v) onFound?.(v); }} />
    <datalist id={id}>{d.data?.map((v) => <option key={v.id} value={v.registrationNo}>{v.vehicleType}</option>)}</datalist></>;
}

/** What people call the two times of a pass. */
function times(type: PassType, v: any): [string, string] {
  if (type === 'VISITOR' || v.trip === 'ARRIVES_FIRST') return [mark('Expected arrival'), mark('Expected departure')];
  if (type === 'VEHICLE') return [mark('Expected exit'), v.trip === 'ONE_WAY' ? mark('Journey should be complete by') : mark('Expected return')];
  return [v.direction === 'IN' ? mark('Expected entry') : mark('Expected exit'), mark('Expected return')];
}
const blankItem = (type: PassType) => Object.fromEntries((ITEM_FIELDS[type] ?? []).map((f) => [f.key, '']));
/** Answers of a saved draft, as the form needs them. */
const saved = (pass: any) => ({ ...Object.fromEntries((pass?.facts ?? []).map((x: any) => { const f = FIELDS[pass.type as PassType].find((y) => y.key === x.key); return [x.key, f?.kind === 'select' ? f.options!.find(([, l]) => l === x.value)?.[0] : x.value]; })),
  ...(pass && { responsibleEmployeeId: pass.responsibleEmployeeId, vehicleNo: pass.vehicleNo ?? '', linkedPassNo: pass.vehiclePassNo ?? '' }), ...pass?.visitor, ...(pass?.employee && { employeeId: pass.employee.employeeId }) });

function PassForm({ type, pass }: { type: PassType; pass?: any }) {
  const router = useRouter(), { user, can, settings, toast } = useSession();
  const reasons = useData<any[]>('/reasons', [], true), gates = useData<any[]>('/gates', [], true);
  const savedId = useRef<number | null>(pass?.id ?? null); // a retry updates the draft instead of creating another
  const [clientKey] = useState(() => crypto.randomUUID()); // the same request sent twice creates one draft
  const [files, setFiles] = useState<File[]>([]);
  const [existing, setExisting] = useState<any[]>(pass?.attachments ?? []);
  const fields = FIELDS[type], itemFields = ITEM_FIELDS[type];
  const f = useForm<Record<string, any>>({
    reasonId: pass?.reasonId ?? '', purpose: pass?.purpose ?? '', gateId: pass?.gateId ?? '', startsAt: pass ? toInput(pass.startsAt) : later(15), returnDueAt: pass ? toInput(pass.returnDueAt) : later(135),
    employeeId: user.employeeId, responsibleEmployeeId: user.employeeId, hostEmployeeId: type === 'VISITOR' ? user.employeeId : null, ...saved(pass),
    items: pass?.items?.length ? pass.items.map((i: any) => ({ ...blankItem(type), ...Object.fromEntries(Object.entries(i).map(([k, x]) => [k, x ?? ''])) })) : [blankItem(type)],
  });
  const v = f.values, reason = reasons.data?.find((r) => r.id === Number(v.reasonId));
  const unfinished = useUnfinished(type, savedId, v, f.set), templates = useData<any[]>(pass ? null : `/saved?kind=TEMPLATE&type=${type}`), [naming, setNaming] = useState(false);
  const company = v.ownership === 'COMPANY_VEHICLE', answers = company ? { ...v, trip: 'RETURNS' } : v;
  const returns = ['VISITOR', 'VEHICLE', 'RETURNABLE'].includes(type) || (type === 'EMPLOYEE' && (reason?.returnRequired ?? true));
  const [start, end] = times(type, answers);
  const needed = (x: Field) => !!(x.required || x.expected || settings.requiredFields.includes(`${type}.${x.key}`));
  const input = (x: Field) => <FieldInput key={x.key} f={x} value={v[x.key]} error={f.errors[x.key]} required={needed(x)} onChange={(y) => f.set({ [x.key]: y })}
    onVehicle={(y) => f.set({ ...(type === 'VEHICLE' && { ownership: y.ownership, vehicleType: y.vehicleType, assetRef: y.assetRef ?? '', hiringCompany: y.ownership === 'HIRED_VEHICLE' ? y.provider ?? '' : '' }) })} />;
  const setItem = (i: number, patch: object) => f.set({ items: v.items.map((x: any, j: number) => (i === j ? { ...x, ...patch } : x)) });
  const itemName = type === 'SCRAP_SELLING' ? itemFields!.filter((x) => x.key !== 'remarks') : itemFields?.filter((x) => x.required);
  const sale = type === 'SCRAP_SELLING' ? v.items.reduce((n: number, i: any) => n + (scrapLine(numbers(i)).value ?? 0), 0) : 0;
  function numbers(x: Record<string, any>) { return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, itemFields!.find((z) => z.key === k)?.kind === 'number' ? num(y) : y])); }

  const save = (submit: boolean) => f.run(() => unfinished.hold(async () => {
    const body: any = { ...Object.fromEntries(fields.filter((x) => applies(x, answers)).map((x) => [x.key, x.kind === 'number' ? num(answers[x.key]) : answers[x.key] || null])), type, reasonId: num(v.reasonId), purpose: v.purpose, gateId: num(v.gateId), startsAt: fromInput(v.startsAt), returnDueAt: returns ? fromInput(v.returnDueAt) : null,
      linkedPassNo: v.linkedPassNo || null, ...(type === 'EMPLOYEE' && { employeeId: v.employeeId }), ...(type === 'VISITOR' && { visitorName: v.visitorName ?? '', company: v.company ?? '', contact: v.contact, hostEmployeeId: v.hostEmployeeId, vehicleNo: v.vehicleNo }),
      ...(itemFields && { items: v.items.map((i: any) => { const x = numbers(i); return Object.fromEntries(itemFields.map((y) => [y.key, x[y.key] === '' ? null : x[y.key]])); }) }) };
    if (savedId.current) await api.put(`/passes/${savedId.current}`, body);
    else savedId.current = (await api.post('/passes', { ...body, clientKey })).id;
    unfinished.inPass();
    const id = savedId.current;
    for (const file of files) {
      const a = await request('POST', `/passes/${id}/attachments?filename=${encodeURIComponent(file.name)}`, file);
      setExisting((x) => [...x, { id: a.data.id, filename: file.name }]);
      setFiles((x) => x.filter((y) => y !== file));
    }
    // A submit whose answer was lost and is sent again gets 409; if the pass has left the draft state, it went in.
    if (submit) await api.post(`/passes/${id}/submit`).catch(async (e) => { if (!(e instanceof ApiError && e.status === 409 && (await api.get(`/passes/${id}`)).status !== 'DRAFT')) throw e; });
    toast(submit ? say('Request submitted for approval.') : say('Draft saved.'));
    router.push(`/passes/${id}`);
  }));
  const shown = fields.filter((x) => applies(x, answers) && !(company && x.key === 'trip'));

  return <><form className="stack" onSubmit={(e) => { e.preventDefault(); void save(true); }}>
    {unfinished.view}
    <TemplatePicker type={type} list={templates} onUse={(data) => f.set(moved(data, later(15)))} />
    <Panel title={t('When and why')}><div className="body grid2">
      {type === 'EMPLOYEE' && (can('pass.create.on_behalf') ? <EmployeePicker label={t('Employee')} required value={v.employeeId} error={f.errors.employeeId} onChange={(employeeId) => f.set({ employeeId })} />
        : <div className="field"><span className="lbl">{t('Employee')}</span><div>{user.displayName}<div className="muted small">{user.employeeNo ?? t('Not linked to an employee record')}</div></div></div>)}
      <Select label={t('Reason')} required empty={t('Choose a reason')} options={(reasons.data ?? []).filter((r) => r.passType === type && (r.isActive || r.id === pass?.reasonId)).map((r) => [r.id, local(r)])} {...f.bind('reasonId')} />
      <DateInput label={t(start)} required {...f.bind('startsAt')} />
      {returns && <DateInput label={t(end)} required min={v.startsAt} {...f.bind('returnDueAt')} />}
      <Select label={t('Gate')} empty={t('Any active gate')} options={(gates.data ?? []).filter((g) => g.isActive).map((g) => [g.id, local(g)])} {...f.bind('gateId')} />
      <Textarea label={type === 'VEHICLE' ? t('Journey Purpose') : t('Purpose')} wide required maxLength={500} rows={2} {...f.bind('purpose')} />
    </div></Panel>
    <Panel title={type === 'VISITOR' ? t('Visitor') : type === 'EMPLOYEE' ? t('Movement') : type === 'VEHICLE' ? t('Vehicle and driver') : type === 'SHIPMENT' ? t('Shipment') : type === 'SCRAP_SELLING' ? t('Buyer and transport') : t('Who and where')}><div className="body grid2">
      {type === 'VISITOR' && <><Input label={t('Visitor name')} required maxLength={150} {...f.bind('visitorName')} /><Input label={t('Company')} required={false} maxLength={150} {...f.bind('company')} /><Input label={t('Contact number')} required={false} hint={t('Stored encrypted')} maxLength={100} {...f.bind('contact')} />
        <EmployeePicker label={t('Person to meet')} required value={v.hostEmployeeId} error={f.errors.hostEmployeeId} onChange={(hostEmployeeId) => f.set({ hostEmployeeId })} /><Input label={t('Vehicle number')} required={false} maxLength={30} {...f.bind('vehicleNo')} /></>}
      {shown.map(input)}
      {itemFields && <Input label={t('Vehicle gate pass number')} required={false} hint={t('If the goods travel with a vehicle that has its own pass')} maxLength={30} {...f.bind('linkedPassNo')} />}
      {type === 'VEHICLE' && <p className="muted small full">{t('The meter readings are taken at the gate, when the vehicle leaves and when it comes back.')}</p>}
    </div></Panel>
    {itemFields && <Panel title={t('Items')} action={<Button icon="plus" onClick={() => f.set({ items: [...v.items, blankItem(type)] })}>{t('Add item')}</Button>}><div className="body stack">
      {v.items.map((i: any, n: number) => {
        const net = type === 'SCRAP_SELLING' && i.grossWeight ? scrapLine(numbers(i)).quantity : null, rest = itemFields.filter((x) => !itemName!.includes(x));
        const cell = (x: Field) => x.key === 'quantity' && net !== null ? <Input key="quantity" label={t('Net weight')} readOnly value={net} /> : <FieldInput key={x.key} f={x} value={i[x.key]} error={f.errors[`items.${n}.${x.key}`]} required={!!x.required} onChange={(y) => setItem(n, { [x.key]: y })} />;
        return <fieldset key={n} className="item"><legend>{t('Item {v}', { v: n + 1 })}</legend><div className="grid2 tight">{itemName!.map(cell)}</div>
          <details open={rest.some((x) => f.errors[`items.${n}.${x.key}`] || (pass && i[x.key])) || undefined}><summary>{t('More details')}</summary><div className="grid2 tight">{rest.map(cell)}</div></details>
          {v.items.length > 1 && <div><Button variant="plain" onClick={() => f.set({ items: v.items.filter((_: any, j: number) => j !== n) })}>{t('Remove item {v}', { v: n + 1 })}</Button></div>}</fieldset>; })}
      {sale > 0 && <div className="total">{t('Sale value')}<b className="num">{sale.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></div>}
    </div></Panel>}
    <Panel title={t('Supporting documents (optional)')}><div className="body stack">
      <p className="muted small">{t('You can submit without a document. Add one only if it helps the approver, for example a letter or a quotation.')}</p>
      {existing.map((a) => <div key={a.id} className="row">{a.filename}<Button variant="plain" onClick={() => request('DELETE', `/attachments/${a.id}`).then(() => setExisting((x) => x.filter((y) => y !== a)), (e) => toast(e.message, 'bad'))}>{t('Remove')}</Button></div>)}
      {files.map((x) => <div key={x.name + x.size} className="row">{x.name}<Button variant="plain" onClick={() => setFiles(files.filter((y) => y !== x))}>{t('Remove')}</Button></div>)}
      <Input label={t('Add files')} hint={t('PDF, PNG or JPEG, up to 5 MB each')} type="file" multiple accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
    </div></Panel>
    <Panel title={t('Who will approve')}><div className="body"><ApprovalRoute type={type} employeeId={v.employeeId} hostEmployeeId={v.hostEmployeeId} /></div></Panel>
    {type === 'EMPLOYEE' && <Allowance employeeId={v.employeeId} at={fromInput(v.startsAt)} />}
    <Problems f={f} type={type} />
    {!pass && <div className="row"><Button variant="plain" icon="plus" onClick={() => setNaming(true)}>{t('Save as a template')}</Button><span className="grow" />{unfinished.status}</div>}{pass && unfinished.status}
    <div className="actions sticky"><Button onClick={() => void save(false)} disabled={f.busy}>{t('Save draft')}</Button><Button type="submit" variant="primary" busy={f.busy}>{t('Submit request')}</Button></div>
  </form>
    {naming && <SaveAs kind="TEMPLATE" type={type} data={v} title={t('Save as a template')} label={t('Name of the template')} done={say('Template saved.')} onClose={() => setNaming(false)} onSaved={templates.reload} />}</>;
}

const COMMON: Record<string, string> = { reasonId: mark('Reason'), gateId: mark('Gate'), startsAt: mark('Expected'), returnDueAt: mark('Expected return'), purpose: mark('Purpose'), employeeId: mark('Employee'), hostEmployeeId: mark('Person to meet'), visitorName: mark('Visitor name'), departmentId: mark('Department'), linkedPassNo: mark('Vehicle gate pass number'), recipientIds: mark('People to inform'), items: mark('Items') };
/** Everything that needs attention, by the name it has in the form. */
function Problems({ f, type }: { f: ReturnType<typeof useForm<Record<string, any>>>; type: PassType }) {
  const all = Object.entries(f.errors), name = (k: string) => { const [a, n, b] = k.split('.'); return b ? `${t('Item {v}', { v: Number(n) + 1 })}, ${t(ITEM_FIELDS[type]?.find((x) => x.key === b)?.label ?? b)}` : t(FIELDS[type].find((x) => x.key === a)?.label ?? COMMON[a] ?? a); };
  return <Alert>{f.message && <>{f.message}{all.length > 0 && <ul>{all.map(([k, m]) => <li key={k}>{name(k)}: {m}</li>)}</ul>}</>}</Alert>;
}

/** An information record by a security officer. Nobody is asked to approve it. */
function GuardroomForm() {
  const router = useRouter(), { user, toast } = useSession(), type = 'TEMPORARY_GUARDROOM';
  const gates = useData<any[]>('/gates'), reasons = useData<any[]>('/reasons'), departments = useData<any[]>('/departments');
  const mine = (gates.data ?? []).filter((g) => g.isActive && user.gateIds.includes(g.id));
  const f = useForm<Record<string, any>>({ gateId: '', departmentId: '', reasonId: '', direction: '', returnDueAt: '', recipientIds: [] }), v = f.values;
  const gateId = v.gateId || (mine.some((g) => g.id === Number(localStorage.getItem('gpms-gate'))) ? localStorage.getItem('gpms-gate') : mine[0]?.id) || '';
  const people = useData(gateId && v.departmentId ? `/guardroom/recipients?departmentId=${v.departmentId}&gateId=${gateId}&reasonId=${v.reasonId || 0}` : null);
  const informed: number[] = people.data?.required ?? [], name = (id: number) => people.data.people.find((p: any) => p.id === id)?.displayName;
  if (gates.data && !mine.length) return <Empty>{t('You are not assigned to an active gate. Ask an administrator.')}</Empty>;
  return <form className="stack" onSubmit={f.submit(async () => {
    const r = await api.post('/guardroom', { ...Object.fromEntries(FIELDS[type].map((x) => [x.key, v[x.key] || null])), gateId: num(gateId), departmentId: num(v.departmentId), reasonId: num(v.reasonId), returnDueAt: fromInput(v.returnDueAt), recipientIds: v.recipientIds });
    toast(say('{passNo} recorded. The responsible people were informed.', { passNo: r.passNo }));
    router.push(`/passes/${r.id}`);
  })}>
    <Alert tone="info"><strong>{t('Notification Only')}</strong><br />{t('No Approval Required')}. {t('This record informs people. It does not give permission to pass the gate.')}</Alert>
    <Panel title={t('Who passed the guardroom')}><div className="body grid2">
      {FIELDS[type].map((x) => <FieldInput key={x.key} f={x} value={v[x.key]} error={f.errors[x.key]} required={!!x.required} onChange={(y) => f.set({ [x.key]: y })} />)}
    </div></Panel>
    <Panel title={t('Where and why')}><div className="body grid2">
      <Select label={t('Gate')} required options={mine.map((g) => [g.id, local(g)])} {...f.bind('gateId')} value={gateId} />
      <Select label={t('Department')} required empty={t('Choose')} options={(departments.data ?? []).filter((d) => d.isActive).map((d) => [d.id, local(d)])} {...f.bind('departmentId')} />
      <Select label={t('Reason')} required empty={t('Choose a reason')} options={(reasons.data ?? []).filter((r) => r.passType === type && r.isActive).map((r) => [r.id, local(r)])} {...f.bind('reasonId')} />
      <DateInput label={t('Expected return')} required={false} {...f.bind('returnDueAt')} />
    </div></Panel>
    <Panel title={t('People to inform')}><div className="body stack">{!people.data ? <p className="muted">{t('Choose a department first.')}</p> : <>
      {informed.length > 0 && <div className="row">{informed.map((id) => <Badge key={id} tone="info">{name(id)}</Badge>)}</div>}
      <MultiCheck label={t('Also inform')} options={people.data.people.filter((p: any) => !informed.includes(p.id) && p.id !== user.id).map((p: any) => [p.id, p.displayName])} value={v.recipientIds} onChange={(recipientIds) => f.set({ recipientIds })} /></>}</div></Panel>
    <Problems f={f} type={type} />
    <div className="actions sticky"><Button type="submit" variant="primary" busy={f.busy}>{t('Save and inform')}</Button></div>
  </form>;
}
