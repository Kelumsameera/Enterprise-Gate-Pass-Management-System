'use client';
import { createContext, use, useState, type ReactNode } from 'react';
import { isLanguage, translate, type Language } from '@shared/i18n';

type Params = Record<string, unknown>;
const Ctx = createContext<{ lang: Language; setLang: (l: Language) => void }>(null!);
export const useLanguage = () => use(Ctx);

/** Text shown while rendering. It changes as soon as the language changes; nothing is reloaded. */
// eslint-disable-next-line react-hooks/rules-of-hooks -- use() may be called in any function that runs during rendering
export const t = (text: string, params?: Params) => translate(use(Ctx).lang, text, params);
/** Name of a department, gate or reason. */
// eslint-disable-next-line react-hooks/rules-of-hooks -- see t()
export const local = (x: { name: string; nameSi?: string | null }) => (use(Ctx).lang === 'si' && x.nameSi) || x.name;
/** The language outside rendering: event handlers, requests. */
export const pageLanguage = (): Language => (document.documentElement.lang === 'si' ? 'si' : 'en');
export const say = (text: string, params?: Params) => translate(pageLanguage(), text, params);
/** Marks a constant that is translated where it is shown. */
export const mark = (text: string) => text;

const COOKIE = 'gpms-lang';
/** True when someone chose a language on this device. */
export const languageChosen = () => document.cookie.includes(COOKIE + '=');

export function LanguageProvider({ initial, children }: { initial: string | undefined; children: ReactNode }) {
  const [lang, set] = useState<Language>(isLanguage(initial) ? initial : 'en');
  const setLang = (l: Language) => {
    document.documentElement.lang = l; // requests read this, so it changes first
    document.cookie = `${COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
    set(l);
  };
  return <Ctx value={{ lang, setLang }}>{children}</Ctx>;
}

export function LanguageSwitch({ onChange }: { onChange?: (l: Language) => void }) {
  const { lang, setLang } = useLanguage();
  return <div className="lang" role="group" aria-label={t('Language')}>{([['en', 'EN', 'English'], ['si', 'සිං', 'සිංහල']] as const).map(([l, short, name]) => (
    <button key={l} type="button" lang={l} title={name} aria-pressed={l === lang} onClick={() => { if (l !== lang) { setLang(l); onChange?.(l); } }}>{short}</button>))}</div>;
}
