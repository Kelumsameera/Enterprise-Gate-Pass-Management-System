'use client';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useLanguage } from '@/i18n';
import { ApiError, request, serverNow } from '@/services/api';

export type Topic = 'passes' | 'movements' | 'notifications' | 'incidents';

/** Last answers of lists that ask for it, so going back to a page shows it at once while it is refreshed. In memory only, and emptied when the session ends. */
const kept = new Map<string, { data: any; meta: any }>();
export const forgetKept = () => kept.clear();
function keepAnswer(key: string, r: { data: any; meta: any }) {
  kept.delete(key);
  kept.set(key, r);
  if (kept.size > 40) kept.delete(kept.keys().next().value!);
}

/** Loads data, keeps the last result while refreshing, and reloads when one of the live topics changes. */
export function useData<T = any>(path: string | null, topics: Topic[] = [], keep = false) {
  const [state, setState] = useState<{ path: string | null; data?: T; meta?: any; error?: ApiError }>({ path: null });
  const [tick, setTick] = useState({ n: 0, live: false });
  const { lang } = useLanguage(); // names and messages from the server follow the language
  const reload = useCallback(() => setTick((t) => ({ n: t.n + 1, live: false })), []);
  const refresh = useCallback(() => setTick((t) => ({ n: t.n + 1, live: true })), []);
  useEffect(() => {
    if (!path) return;
    const ac = new AbortController();
    request<T>('GET', path, undefined, ac.signal, tick.live).then(
      (r) => { if (keep && !ac.signal.aborted) keepAnswer(lang + path, r); setState({ path, ...r }); },
      (error) => { if (!ac.signal.aborted) { if (error.status >= 400 && error.status < 500) kept.delete(lang + path); setState((s) => ({ ...(s.path === path && s), path, error })); } },
    );
    return () => ac.abort();
  }, [path, tick, lang, keep]);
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
  // Only until the first answer of this page arrives. `loading` stays true, so the page shows that it is refreshing.
  const old = keep && path && !same ? kept.get(lang + path) : undefined;
  return { data: same ? state.data : old?.data as T | undefined, meta: same ? state.meta : old?.meta, error: state.path === path ? state.error : undefined, loading: !!path && state.path !== path, reload };
}

/** The server's time, renewed twice a minute, for times that are still running. */
export function useNow() {
  const [now, setNow] = useState(serverNow);
  useEffect(() => { const timer = setInterval(() => setNow(serverNow()), 30_000); return () => clearInterval(timer); }, []);
  return now;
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
