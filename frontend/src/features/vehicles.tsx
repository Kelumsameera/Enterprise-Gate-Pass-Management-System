'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ActionForm, type Action } from '@/components/action-form';
import { Alert, Badge, Button, Checkbox, FormActions, Input, Loaded, Modal, PageHead, Pager, Panel, Segments, Select, Table } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { local, mark, say, t } from '@/i18n';
import { useSession } from '@/providers/session';
import { api, qs } from '@/services/api';
import { dateTime, num } from '@/utils/format';

const OWNERS = [['COMPANY_VEHICLE', mark('Company Vehicle')], ['HIRED_VEHICLE', mark('Hired Vehicle')]] as const;
const owner = (k: string) => OWNERS.find(([x]) => x === k)![1];

function VehicleForm({ v, onClose, onSaved }: { v: any; onClose: () => void; onSaved: () => void }) {
  const { settings } = useSession(), departments = useData<any[]>('/departments');
  const f = useForm<Record<string, any>>({ registrationNo: '', ownership: '', vehicleType: '', departmentId: '', assetRef: '', provider: '', lastReading: '', isActive: true, ...v });
  return <Modal title={v.id ? t('Edit vehicle') : t('Add vehicle')} onClose={onClose}><form className="grid2" onSubmit={f.submit(async (x) => {
    const body = { registrationNo: x.registrationNo, ownership: x.ownership, vehicleType: x.vehicleType, departmentId: num(x.departmentId), assetRef: x.assetRef, provider: x.provider, isActive: x.isActive };
    await (v.id ? api.put(`/vehicles/${v.id}`, body) : api.post('/vehicles', { ...body, lastReading: num(x.lastReading) })); onSaved();
  })}>
    <Input label={t('Vehicle Registration Number')} required maxLength={30} {...f.bind('registrationNo')} />
    <Select label={t('Vehicle type')} required empty={t('Choose')} options={settings.lists.vehicle_types.split('\n').map((x) => [x, t(x)])} {...f.bind('vehicleType')} />
    <div className="full"><Segments show required label={t('Vehicle Ownership Type')} value={f.values.ownership} error={f.errors.ownership} options={OWNERS.map(([k, l]) => [k, t(l)])} onChange={(ownership) => f.set({ ownership })} /></div>
    <Select label={t('Department')} empty={t('None')} options={(departments.data ?? []).map((d) => [d.id, local(d)])} {...f.bind('departmentId')} />
    {f.values.ownership === 'HIRED_VEHICLE' ? <Input label={t('Vehicle owner or hiring company')} required={false} {...f.bind('provider')} /> : <Input label={t('Vehicle ID or asset reference')} required={false} {...f.bind('assetRef')} />}
    {!v.id && <Input label={t('Last meter reading')} hint={t('In kilometres, as shown on the odometer')} required={false} type="number" min="0" step="0.1" {...f.bind('lastReading')} />}
    <Checkbox label={t('Active')} {...f.check('isActive')} /><div className="full"><Alert>{f.message}</Alert></div><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
export function Vehicles() {
  const { can, toast } = useSession(), [q, setQ] = useState<Record<string, any>>({}), d = useData<any[]>('/vehicles' + qs(q), ['movements']);
  const [form, setForm] = useState<any>(null), [action, setAction] = useState<Action | null>(null), set = (p: object) => setQ({ ...q, page: 1, ...p });
  return <><PageHead title={t('Vehicles')}>{can('vehicle.manage') && <Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('Add vehicle')}</Button>}</PageHead>
    <Panel><div className="filters"><Input label={t('Search')} type="search" wide placeholder={t('Vehicle Registration Number')} value={q.q ?? ''} onChange={(e) => set({ q: e.target.value })} />
      <Select label={t('Vehicle Ownership Type')} empty={t('All')} options={OWNERS.map(([k, l]) => [k, t(l)])} value={q.ownership ?? ''} onChange={(e) => set({ ownership: e.target.value })} /></div>
      <Loaded of={d}><Table caption={t('Vehicles')} busy={d.loading} rows={d.data ?? []} empty={t('No vehicles yet. A vehicle is added here after its first journey, or add it now.')} columns={[
        { label: t('Vehicle'), render: (r) => <div><strong className="plate">{r.registrationNo}</strong><div className="muted small">{t(r.vehicleType)}</div></div> }, { label: t('Vehicle Ownership Type'), render: (r) => <div>{t(owner(r.ownership))}<div className="muted small">{r.provider ?? r.assetRef}</div></div> }, { label: t('Department'), render: (r) => r.departmentName },
        { label: t('Last meter reading'), right: true, render: (r) => r.lastReading != null && <div>{t('{n} km', { n: r.lastReading.toLocaleString('en') })}<div className="muted small">{dateTime(r.lastReadingAt)}</div></div> },
        { label: t('Status'), render: (r) => (r.onPassNo ? <Link href={`/passes/${r.onPassId}`}><Badge tone="info">{t('On a journey')}</Badge></Link> : <Badge tone={r.isActive ? 'ok' : ''}>{r.isActive ? t('Available') : t('Inactive')}</Badge>) },
        { label: '', render: (r) => <div className="row">{can('vehicle.manage') && <Button onClick={() => setForm(r)}>{t('Edit')}</Button>}{can('vehicle.correct') && !r.onPassNo && <Button variant="plain" onClick={() => setAction({ title: t('Odometer was replaced'), text: r.registrationNo, label: t('Save'), post: `/vehicles/${r.id}/odometer-reset`, done: say('Odometer change saved.'), fields: [{ key: 'reading', label: t('First reading of the new odometer'), kind: 'km' }, { key: 'reason', label: t('Reason'), kind: 'area' }] })}>{t('Odometer was replaced')}</Button>}</div> },
      ]} /><Pager meta={d.meta} onPage={(page) => setQ({ ...q, page })} /></Loaded></Panel>
    {form && <VehicleForm v={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); toast(say('Vehicle saved.')); d.reload(); }} />}
    {action && <ActionForm a={action} onClose={() => setAction(null)} onDone={(m) => { setAction(null); toast(m); d.reload(); }} />}</>;
}
