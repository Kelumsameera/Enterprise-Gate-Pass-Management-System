// English text is the translation key, so English is always complete and is the fallback.
// shared/si.json holds the Sinhala text. "npm run i18n:check" fails when one is missing.
import si from './si.json' with { type: 'json' };

export const LANGUAGES = ['en', 'si'] as const;
export type Language = (typeof LANGUAGES)[number];
export const isLanguage = (v: unknown): v is Language => LANGUAGES.includes(v as Language);

/** Words the company added in the settings, such as designations. Lines of "English = Sinhala". */
let terms: Record<string, string> = {};
export const setTerms = (text: string) => { terms = Object.fromEntries(text.split('\n').map((l) => l.split('=').map((x) => x.trim())).filter((p) => p.length === 2 && p[0] && p[1])); };

/** Translates text and fills {placeholders}. */
export function translate(lang: Language, text: string, params?: Record<string, unknown>) {
  const s = lang === 'si' ? ((si as Record<string, string>)[text] ?? terms[text] ?? text) : text;
  return params ? s.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? '')) : s;
}
