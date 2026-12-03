'use client';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useLanguage } from '@/i18n';
import { ApiError, request } from '@/services/api';

export type Topic = 'passes' | 'movements' | 'notifications' | 'incidents';

/** Loads data, keeps the last result while refreshing, and reloads when one of the live topics changes. */
export function useData<T = any>(path: string | null, topics: Topic[] = []) {
  const [state, setState] = useState<{ path: string | null; data?: T; meta?: any; error?: ApiError }>({ path: null });
  const [tick, setTick] = useState({ n: 0, live: false });
  const { lang } = useLanguage(); // names and messages from the server follow the language
  const reload = useCallback(() => setTick((t) => ({ n: t.n + 1, live: false })), []);
  const refresh = useCallback(() => setTick((t) => ({ n: t.n + 1, live: true })), []);
  useEffect(() => {
    if (!path) return;
    const ac = new AbortController();
    request<T>('GET', path, undefined, ac.signal, tick.live).then(
      (r) => setState({ path, ...r }),
      (error) => { if (!ac.signal.aborted) setState((s) => ({ ...(s.path === path && s), path, error })); },
    );
    return () => ac.abort();
  }, [path, tick, lang]);
  const key = topics.join();
  useEffect(() => {
    if (!key) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const on = (e: Event) => {
      const topic = (e as CustomEvent).detail;
      if (topic !== 'all' && !key.split(',').includes(topic)) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 200 + Math.random() * 400); // group bursts and spread clients out
    };
    window.addEventListener('gpms-live', on);
    return () => { clearTimeout(timer); window.removeEventListener('gpms-live', on); };
  }, [key, refresh]);
  const same = path?.split('?')[0] === state.path?.split('?')[0];
  return { data: same ? state.data : undefined, meta: same ? state.meta : undefined, error: state.path === path ? state.error : undefined, loading: !!path && state.path !== path, reload };
}

export function useForm<T extends Record<string, any>>(initial: T) {
  const [values, setValues] = useState<T>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const set = (patch: Partial<T>) => setValues((v) => ({ ...v, ...patch }));
  const bind = (name: keyof T & string) => ({
    name, value: values[name] ?? '', error: errors[name],
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set({ [name]: e.target.value } as Partial<T>),
  });
  const check = (name: keyof T & string) => ({ name, checked: !!values[name], onChange: (e: ChangeEvent<HTMLInputElement>) => set({ [name]: e.target.checked } as Partial<T>) });
  const run = async (fn: (v: T) => Promise<unknown>) => {
    if (lock.current) return; // ignores double clicks
    lock.current = true;
    setBusy(true); setErrors({}); setMessage('');
    try { await fn(values); } catch (e) {
      const err = e as ApiError;
      setErrors(Object.fromEntries((err.details ?? []).map((d) => [d.field, d.message])));
      setMessage(err.message);
      // Take people to the first answer that needs attention.
      if (err.details?.length) setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 50);
    }
    lock.current = false;
    setBusy(false);
  };
  const submit = (fn: (v: T) => Promise<unknown>) => (e: FormEvent) => { e.preventDefault(); void run(fn); };
  return { values, set, bind, check, errors, message, busy, submit, run };
}
