'use client';
import { useRouter } from 'next/navigation';
import hot, { Toaster } from 'react-hot-toast';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { PassType } from '@shared/domain';
import { setTerms, type Language } from '@shared/i18n';
import { Icon } from '@/components/icons';
import { Button, Empty, Loading } from '@/components/ui';
import { forgetKept } from '@/hooks/data';
import { api, setCsrf, type ApiError } from '@/services/api';
import { checkHere } from '@/services/push';
import { languageChosen, pageLanguage, t, useLanguage } from '@/i18n';
import type { Tone } from '@/utils/format';

export interface Me {
  user: { id: number; username: string; displayName: string; email: string | null; employeeId: number | null; employeeNo: string | null; mfaEnabled: boolean; language: Language | null; permissions: string[]; roles: { key: string; name: string }[]; gateIds: number[] };
  photoId: number | null;
  mfaSetupRequired: boolean;
  settings: { companyName: string; accent: string; manualLookup: boolean; gateMovements: boolean; language: Language; terms: string; contact: string; logo: number | null; modules: Record<PassType, boolean>; requiredFields: string[]; lists: Record<'vehicle_types' | 'scrap_categories' | 'units', string> };
}
interface Session extends Me { can: (...p: string[]) => boolean; refresh: () => Promise<void>; toast: (text: string, tone?: Tone) => void }
const Ctx = createContext<Session>(null!);
export const useSession = () => useContext(Ctx);

export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter(), { setLang } = useLanguage();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');

  const refresh = useCallback(() => api.get('/auth/me').then((d) => { setCsrf(d.csrfToken); setTerms(d.settings.terms); setMe(d); setError(''); }, (e: ApiError) => { if (e.status !== 401) setError(e.message); }), []);
  const toast = useCallback((text: string, tone: Tone = 'ok') => {
    // The same message twice is shown once.
    if (tone === 'ok') hot.success(text, { id: text, duration: 5000 });
    else if (tone === 'bad') hot.error(text, { id: text, duration: 9000, ariaProps: { role: 'alert', 'aria-live': 'assertive' } });
    else hot(text, { id: text, duration: 7000, icon: <span className={`toast-icon ${tone}`}><Icon name="alert" /></span> });
  }, []);

  useEffect(() => {
    const out = () => router.replace('/login?next=' + encodeURIComponent(location.pathname + location.search));
    window.addEventListener('gpms-signed-out', out);
    void refresh();
    return () => { window.removeEventListener('gpms-signed-out', out); forgetKept(); };
  }, [refresh, router]);

  const userId = me?.mfaSetupRequired ? undefined : me?.user.id, accent = me?.settings.accent;
  // The account's language wins when it changed on the server: first sign-in on this device, or a change made elsewhere.
  const saved = me && (me.user.language ?? (languageChosen() ? null : me.settings.language));
  useEffect(() => { if (saved && saved !== pageLanguage()) setLang(saved); }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (accent) document.documentElement.style.setProperty('--accent', accent); }, [accent]);

  useEffect(() => { if (userId) void checkHere().catch(() => {}); }, [userId]);

  // One live connection per tab. Everything is refetched after a reconnect, so missed events do not matter.
  useEffect(() => {
    if (!userId) return;
    let es: EventSource, timer: ReturnType<typeof setTimeout>;
    const send = (topic: string) => window.dispatchEvent(new CustomEvent('gpms-live', { detail: topic }));
    // The gate screen shows this: without a live link to the server nothing on screen may be trusted as current.
    const connected = (on: boolean) => { (window as any).gpmsConnected = on; window.dispatchEvent(new CustomEvent('gpms-connection', { detail: on })); };
    const open = (first: boolean) => {
      es = new EventSource('/api/v1/events');
      es.addEventListener('ready', () => { if (!first) send('all'); first = false; connected(true); });
      es.onmessage = (e) => send(JSON.parse(e.data).topic);
      es.onerror = () => { connected(false); if (es.readyState === EventSource.CLOSED) timer = setTimeout(() => { void refresh(); open(false); }, 5000); };
    };
    open(true);
    return () => { clearTimeout(timer); es.close(); };
  }, [userId, refresh]);

  if (!me) return error ? <Empty action={<Button onClick={refresh}>{t('Try again')}</Button>}>{error}</Empty> : <Loading />;
  return <Ctx.Provider value={{ ...me, refresh, toast, can: (...p) => p.some((k) => me.user.permissions.includes(k)) }}>
    {children}
    <Toaster position="top-center" containerClassName="toasts" containerStyle={{ top: 64 }} toastOptions={{ style: { background: 'var(--surface)', color: 'var(--ink)', borderRadius: 18, padding: '10px 14px', boxShadow: 'var(--shadow)', overflowWrap: 'anywhere' } }} />
  </Ctx.Provider>;
}
