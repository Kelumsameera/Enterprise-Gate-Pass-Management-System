import { TIME_ZONE, TYPE_NAMES, words as label, type PassStatus, type PassType } from '@shared/domain';
import { mark, t } from '@/i18n';

const dt = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); // the same in both languages
const hm = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' });
const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE });
export const dateTime = (v?: string | null) => (v ? dt.format(new Date(v)).replace(',', '') : '');
export const timeOnly = (v?: string | null) => (v ? hm.format(new Date(v)) : '');
export const localDate = (d = new Date()) => ymd.format(d);

/** A number of minutes as people say it. Only for rendering. */
export const span = (m: number) => (m >= 60 ? t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 }) : t('{m} min', { m }));

/** Form values are factory local time (Asia/Colombo is UTC+05:30 all year), whatever the device's own time zone. */
export const toInput = (v?: string | Date | null) => (v ? new Date(new Date(v).getTime() + 330 * 60_000).toISOString().slice(0, 16) : '');
export const fromInput = (v: string) => (v ? new Date(v + ':00+05:30').toISOString() : null);

/** Label of a code such as PENDING_MANAGER, in the reader's language. Only for rendering. */
export const words = (s: string) => t(label(s));
/** Full name of a gate pass type. Types of old records have no official name. */
export const typeName = (s: string) => t(TYPE_NAMES[s as PassType] ?? label(s));
export const num = (v: unknown) => (v === '' || v === null || v === undefined ? null : Number(v));

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | '';
export const STATUS: Record<PassStatus, [string, Tone]> = {
  DRAFT: [mark('Draft'), ''], PENDING_EXECUTIVE: [mark('Executive approval'), 'warn'], PENDING_MANAGER: [mark('Manager approval'), 'warn'], PENDING_APPROVAL: [mark('Awaiting approval'), 'warn'],
  APPROVED: [mark('Approved'), 'ok'], ISSUED: [mark('Ready to use'), 'ok'], ACTIVE: [mark('In progress'), 'info'], COMPLETED: [mark('Completed'), ''],
  REJECTED: [mark('Rejected'), 'bad'], CANCELLED: [mark('Cancelled'), ''], EXPIRED: [mark('Expired'), 'bad'], REVOKED: [mark('Revoked'), 'bad'], RECORDED: [mark('Recorded'), 'info'],
};
