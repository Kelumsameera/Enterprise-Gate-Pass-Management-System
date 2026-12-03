import { AsyncLocalStorage } from 'node:async_hooks';
import { isLanguage, translate, type Language } from '../../../shared/i18n.ts';

/** Language of the request being handled. */
export const requestLanguage = new AsyncLocalStorage<{ lang: Language }>();
export const lang = (): Language => requestLanguage.getStore()?.lang ?? 'en';
export const parseLanguage = (header = ''): Language => {
  const first = header.split(',')[0].trim().slice(0, 2).toLowerCase();
  return isLanguage(first) ? first : 'en';
};
export const tr = (text: string, params?: Record<string, unknown>, l = lang()) => translate(l, text, params);
/** Aggregation value: the Sinhala name when there is one and it was asked for. */
export const localName = (field = 'name') => (lang() === 'si' ? { $ifNull: [`$${field}Si`, `$${field}`] } : `$${field}`);
