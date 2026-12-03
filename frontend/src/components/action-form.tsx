'use client';
import type { ReactNode } from 'react';
import { useForm } from '@/hooks/data';
import { t } from '@/i18n';
import { api, jpeg, request } from '@/services/api';
import { fromInput } from '@/utils/format';
import { Alert, Checkbox, DateInput, FormActions, Input, Modal, PhotoInput, Segments, Textarea } from './ui';

/** km: a meter reading. photo: uploaded to the address in `to` first. */
export interface Ask { key: string; label: string; kind?: 'area' | 'when' | 'km' | 'check' | 'photo' | 'choice' | 'password'; required?: boolean; hint?: string; to?: string; options?: [string, string][] }
export interface Action { title: string; text?: ReactNode; label: string; danger?: boolean; post: string; fields: Ask[]; start?: Record<string, any>; done: string | ((result: any) => string); note?: (values: Record<string, any>) => ReactNode }

/** One step that changes a record and asks for a few answers first. */
export function ActionForm({ a, onClose, onDone }: { a: Action; onClose: () => void; onDone: (message: string) => void }) {
  const f = useForm<Record<string, any>>({ ...Object.fromEntries(a.fields.map((x) => [x.key, x.kind === 'check' ? false : x.kind === 'photo' ? null : ''])), ...a.start });
  return <Modal title={a.title} onClose={onClose}><form className="stack" onSubmit={f.submit(async (v) => {
    const body: Record<string, unknown> = {};
    for (const x of a.fields) body[x.key] = x.kind === 'km' ? Number(v[x.key]) : x.kind === 'when' ? fromInput(v[x.key]) : x.kind === 'photo' ? (v[x.key] ? (await request('POST', x.to!, await jpeg(v[x.key]))).data.id : null) : v[x.key];
    const result = await api.post(a.post, body);
    onDone(typeof a.done === 'string' ? a.done : a.done(result));
  })}>
    {a.text && <div>{a.text}</div>}
    {a.fields.map((x) => { const p = { label: x.label, hint: x.hint, required: x.required ?? true, ...f.bind(x.key) };
      return x.kind === 'check' ? <Checkbox key={x.key} label={x.label} hint={x.hint} required={p.required} {...f.check(x.key)} /> : x.kind === 'photo' ? <PhotoInput key={x.key} label={x.label} required={p.required} error={f.errors[x.key]} value={f.values[x.key]} onChange={(file) => f.set({ [x.key]: file })} />
        : x.kind === 'choice' ? <Segments key={x.key} show label={x.label} value={f.values[x.key]} options={x.options!} onChange={(y) => f.set({ [x.key]: y })} /> : x.kind === 'area' ? <Textarea key={x.key} {...p} maxLength={500} /> : x.kind === 'when' ? <DateInput key={x.key} {...p} />
        : x.kind === 'km' ? <Input key={x.key} {...p} type="number" inputMode="decimal" min="0" step="0.1" /> : <Input key={x.key} {...p} type={x.kind === 'password' ? 'password' : 'text'} autoComplete={x.kind === 'password' ? 'current-password' : 'off'} maxLength={300} />; })}
    {a.note?.(f.values)}
    <Alert>{f.message}</Alert><FormActions busy={f.busy} onCancel={onClose} label={a.label} variant={a.danger ? 'danger' : 'primary'} /></form></Modal>;
}

const km = (n: number | null) => (n === null || n === undefined || Number.isNaN(n) ? '–' : n.toLocaleString('en', { maximumFractionDigits: 1 }));
/** A journey from its first to its last meter reading, with the distance between them. */
export function Journey({ start, end, distance, from, to }: { start: number | null; end: number | null; distance: number | null; from?: ReactNode; to?: ReactNode }) {
  return <dl className="journey">
    <div><dt>{t('Start Meter Reading')}</dt><dd className="odo num">{km(start)}</dd>{from && <dd className="muted small">{from}</dd>}</div>
    <div className="road"><dt>{t('Total Distance Travelled')}</dt><dd><b className="num">{km(distance)}</b> {t('Kilometres')}</dd></div>
    <div><dt>{t('End Meter Reading')}</dt><dd className="odo num">{km(end)}</dd>{to && <dd className="muted small">{to}</dd>}</div>
  </dl>;
}
