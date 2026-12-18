'use client';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Json, SavedItem } from '@shared/api';
import { Alert, Button, Input, Modal, FormActions, Select } from '@/components/ui';
import { useData, useForm } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api, ApiError, qs } from '@/services/api';
import { say, t } from '@/i18n';
import { dateTime, fromInput, toInput } from '@/utils/format';

type Answers = Record<string, any>;
type Saved = Json<SavedItem>;

/** Keeps the request being filled in on the server, so a closed page, an empty battery or another device loses nothing. */
export function useUnfinished(type: string, passIdRef: RefObject<number | null>, values: Answers, set: (v: Answers) => void) {
  const [found, setFound] = useState<Saved | null>(null), [note, setNote] = useState<{ at?: string; problem?: string }>({});
  const dirty = useRef(false), first = useRef(values), version = useRef(0), ready = useRef(false), stopped = useRef(false), forgot = useRef(false), sending = useRef<Promise<void> | null>(null), latest = useRef(values);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Leaving the page with answers that are not saved anywhere asks first.
  useEffect(() => { latest.current = values; if (values !== first.current) dirty.current = true; }, [values]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  useEffect(() => {
    let gone = false;
    api.get<Saved[]>('/saved' + qs({ kind: 'DRAFT', type, passId: passIdRef.current ?? 0 })).then(([x]) => { if (gone) return; if (x) setFound(x); else ready.current = true; }, () => { if (!gone) ready.current = true; });
    return () => { gone = true; clearTimeout(timer.current); };
  }, [type, passIdRef]);

  const send = useCallback(async () => {
    while (sending.current) await sending.current; // one at a time, so the versions stay in order
    if (!ready.current || stopped.current || !dirty.current) return;
    const data = latest.current;
    sending.current = api.put('/saved/unfinished', { type, passId: passIdRef.current ?? 0, version: version.current, data }).then((r) => {
      version.current = r.version;
      if (latest.current === data) dirty.current = false;
      setNote({ at: r.updatedAt });
    }, (e: ApiError) => {
      // Saving by itself is a help, never a hurdle: the form goes on working without it.
      if (e.status === 409) stopped.current = true;
      setNote({ problem: e.status === 409 ? e.message : say('Your answers are not saved yet. Keep this page open.') });
    }).finally(() => { sending.current = null; });
    await sending.current;
  }, [type, passIdRef]);
  useEffect(() => {
    if (!dirty.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void send(), 1500);
  }, [values, send]);
  useEffect(() => {
    const now = () => void send(), hide = () => { if (document.visibilityState === 'hidden') now(); };
    window.addEventListener('online', now);
    document.addEventListener('visibilitychange', hide);
    return () => { window.removeEventListener('online', now); document.removeEventListener('visibilitychange', hide); void send(); };
  }, [send]);

  /** Runs a real save with autosaving held back, so a late copy cannot appear after it. */
  const hold = async <T,>(work: () => Promise<T>) => {
    const was = ready.current;
    ready.current = forgot.current = false;
    clearTimeout(timer.current);
    await sending.current;
    try { const out = await work(); stopped.current = true; return out; }
    catch (e) { ready.current = was || forgot.current; throw e; }
  };
  /** Call when the answers are saved in a pass: the server forgets its unfinished copy at the same moment. */
  const inPass = () => { version.current = 0; forgot.current = true; dirty.current = false; setFound(null); setNote({}); };
  const view = found ? <Alert tone="info"><div className="row"><span className="grow">{t('You have an unfinished request from {at}.', { at: dateTime(found.updatedAt) })}</span>
    <Button variant="primary" onClick={() => { version.current = found.version; ready.current = true; set(found.data); setNote({ at: found.updatedAt }); setFound(null); }}>{t('Continue')}</Button>
    <Button onClick={() => void api.del(`/saved/${found.id}`).catch(() => {}).then(() => { version.current = 0; ready.current = true; setFound(null); void send(); })}>{t('Start again')}</Button></div></Alert> : null;
  const [start] = useState(values), waiting = found && values !== start ? t('Your answers are not saved yet. Choose Continue or Start again at the top of the page.') : '';
  const status = <span className="muted small" role="status">{waiting || (note.problem ?? (note.at ? t('Saved automatically, {at}', { at: dateTime(note.at) }) : ''))}</span>;
  return { view, status, hold, inPass };
}

/** The same length of time as before, starting soon. */
export function moved(data: Answers, start: string): Answers {
  const span = Date.parse(data.returnDueAt) - Date.parse(data.startsAt);
  return { ...data, startsAt: start, returnDueAt: span > 0 ? toInput(new Date(Date.parse(fromInput(start)!) + span)) : data.returnDueAt };
}

/** Fills the form from a template the person saved earlier. */
export function TemplatePicker({ type, list, onUse }: { type: string; list: ReturnType<typeof useData<Saved[]>>; onUse: (data: Answers) => void }) {
  const { toast } = useSession(), [id, setId] = useState('');
  if (!list.data?.length) return null;
  const chosen = list.data.find((x) => String(x.id) === id);
  return <div className="row" data-type={type}><div className="grow"><Select label={t('Start from a template')} empty={t('No template')} options={list.data.map((x) => [x.id, x.name])} value={id} onChange={(e) => { setId(e.target.value); const x = list.data!.find((y) => String(y.id) === e.target.value); if (x) onUse(x.data); }} /></div>
    {chosen && <Button variant="plain" onClick={() => api.del(`/saved/${chosen.id}`).then(() => { setId(''); list.reload(); toast(say('Template deleted.')); }, (e) => toast(e.message, 'bad'))}>{t('Delete this template')}</Button>}</div>;
}

/** Asks for a name and saves answers or filters under it. */
export function SaveAs({ kind, type, data, title, label, done, onClose, onSaved }: { kind: 'TEMPLATE' | 'REPORT'; type: string; data: Answers; title: string; label: string; done: string; onClose: () => void; onSaved: (id: number) => void }) {
  const { toast } = useSession(), f = useForm({ name: '' });
  return <Modal title={title} onClose={onClose}><form className="stack" onSubmit={f.submit(async (v) => { const r = await api.post('/saved', { kind, type, name: v.name, data }); toast(done); onSaved(r.id); onClose(); })}>
    <Input label={label} required maxLength={60} autoFocus {...f.bind('name')} /><Alert>{f.message}</Alert><FormActions busy={f.busy} onCancel={onClose} /></form></Modal>;
}
