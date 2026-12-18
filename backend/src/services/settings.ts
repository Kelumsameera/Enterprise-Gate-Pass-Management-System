import { z } from 'zod';
import { PASS_TYPES } from '../../../shared/domain.ts';
import { FIELDS } from '../../../shared/fields.ts';
import { setTerms } from '../../../shared/i18n.ts';
import { c } from '../database/db.ts';
import { SETTINGS } from '../database/reference.ts';
import { quarantined, readFile } from './files.ts';

type Key<P extends string> = `${P}.${Lowercase<(typeof PASS_TYPES)[number]>}`;
const perType = <P extends string, T extends z.ZodType>(key: P, type: T) => Object.fromEntries(PASS_TYPES.map((t) => [`${key}.${t.toLowerCase()}`, type])) as Record<Key<P>, T>;
const mins = z.number().int().min(0).max(60 * 24 * 30);
const lines = z.string().trim().min(1, 'Enter at least one line').max(3000).transform((s) => [...new Set(s.split('\n').map((l) => l.trim()).filter(Boolean))].join('\n'));
const ids = z.array(z.number().int().positive()).max(50).default([]);
/** Who is informed of a temporary guardroom record. An empty condition matches everything. */
const rule = z.object({ departmentId: z.number().int().nullish(), gateId: z.number().int().nullish(), reasonId: z.number().int().nullish(), executive: z.boolean().default(false), manager: z.boolean().default(false), roleIds: ids, userIds: ids });
const OPTIONAL = PASS_TYPES.flatMap((t) => FIELDS[t].filter((f) => !f.required).map((f) => `${t}.${f.key}`));

/** Every configurable policy, with its validation. Defaults are in database/reference.ts. */
export const settingsSchema = z.object({
  'branding.company_name': z.string().trim().min(1).max(120),
  'branding.accent': z.string().regex(/^#[0-9a-f]{6}$/i, 'Use a hex colour such as #0f766e'),
  'branding.contact': z.string().trim().max(300),
  'branding.logo': z.number().int().nullable(),
  ...perType('modules', z.boolean()),
  ...perType('prefix', z.string().trim().toUpperCase().regex(/^[A-Z]{2,5}$/, 'Use 2 to 5 letters')),
  'pass.early_minutes': mins,
  ...perType('pass.late_minutes', mins),
  'pass.due_soon_minutes': mins,
  'fields.required': z.array(z.string()).transform((v) => v.filter((k) => OPTIONAL.includes(k))),
  'return.max_days': z.number().int().min(0).max(3650),
  'lists.vehicle_types': lines,
  'lists.scrap_categories': lines,
  'lists.units': lines,
  'vehicle.require_meter_photo': z.boolean(),
  'gate.scrap_tolerance_percent': z.number().min(0).max(20),
  'guardroom.rules': z.array(rule).max(50),
  'guardroom.procedure': z.string().trim().max(200),
  'approval.distinct_approvers': z.boolean(),
  'gate.min_seconds_between_movements': z.number().int().min(0).max(3600),
  'gate.enforce_operating_hours': z.boolean(),
  'gate.allow_manual_lookup': z.boolean(),
  'auth.registration': z.boolean(),
  'auth.require_admin_mfa': z.boolean(),
  'auth.session_idle_minutes': z.number().int().min(5).max(1440),
  'auth.session_max_hours': z.number().int().min(1).max(168),
  'language.default': z.enum(['en', 'si']),
  'language.report': z.enum(['user', 'en', 'si']),
  'language.terms': z.string().max(20_000).default(''),
});
export type Settings = z.infer<typeof settingsSchema>;

let current: Settings, version = 0, logo: Buffer | null = null;
/** Loaded at startup and refreshed when any server changes them. */
export async function loadSettings() {
  const rows = await c.system_settings.find().toArray(), before = current?.['branding.logo'];
  version = rows.find((r) => r._id === ('version' as any))?.value ?? 0;
  current = settingsSchema.parse({ ...SETTINGS, ...Object.fromEntries(rows.map((r) => [r._id, r.value])) });
  setTerms(current['language.terms']);
  const id = current['branding.logo'];
  if (id !== before) { const a = id && (await c.attachments.findOne({ _id: id })); logo = a && !(await quarantined(a.fileId)) ? await readFile(a.fileId) : null; }
  return current;
}
export const getSettings = () => current;
export const settingsVersion = () => version;
/** The uploaded logo, if there is one. */
export const getLogo = () => logo;
