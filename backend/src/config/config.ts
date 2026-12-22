import { resolve } from 'node:path';
import { z } from 'zod';

const root = resolve(import.meta.dirname, '../../..');
const path = z.string().transform((p) => resolve(root, p));
/** Each environment may use exactly one database, so test and seed commands can never reach production data. */
export const DATABASES = { production: 'GatePassesManagementSystem', development: 'GatePassesManagementSystem_dev', test: 'GatePassesManagementSystem_test' } as const;

const env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    PORT: z.coerce.number().int().default(4000),
    APP_URL: z.string().min(1),
    DATABASE_PROVIDER: z.literal('mongodb').default('mongodb'),
    MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//, 'must start with mongodb:// or mongodb+srv://'),
    MONGODB_DB_NAME: z.string().default(''),
    APP_KEY: z.string().refine((s) => Buffer.from(s, 'base64').length === 32, 'must be 32 random bytes, base64 encoded'),
    LOGO_PATH: path.default(resolve(root, 'backend/assets/logo.png')),
    TRUST_PROXY: z.coerce.number().int().min(0).default(1),
    SMTP_URL: z.string().default(''),
    MAIL_FROM: z.string().default(''),
    // Optional Microsoft 365 mail without a mailbox password. Used instead of SMTP_URL. Steps: docs/microsoft-mail.md
    MICROSOFT_TENANT_ID: z.string().regex(/^[\w.-]*$/, 'must be the directory (tenant) ID').default(''),
    MICROSOFT_CLIENT_ID: z.string().default(''),
    MICROSOFT_CLIENT_SECRET: z.string().default(''),
    // Optional "Sign in with Google". Both come from the Google Cloud console.
    GOOGLE_CLIENT_ID: z.string().default(''),
    GOOGLE_CLIENT_SECRET: z.string().default(''),
    // "local" = factory server, "cloud" = public server. Gate movements can be limited to the factory server.
    DEPLOYMENT_MODE: z.enum(['local', 'cloud']).default('local'),
    ALLOW_GATE_MOVEMENTS: z.enum(['true', 'false']).optional(),
    // When set, only requests that carry it are answered. The public web app adds it, so nobody can go around the web app.
    PROXY_SECRET: z.string().refine((s) => !s || s.length >= 32, 'must have at least 32 characters').default(''),
    RUN_JOBS: z.enum(['true', 'false']).default('true'),
    // Optional push messages. Keys: npm run push:keys. The subject is a mailto: or https: address of the administrator.
    VAPID_PUBLIC_KEY: z.string().refine((s) => !s || (Buffer.from(s, 'base64url').length === 65 && Buffer.from(s, 'base64url')[0] === 4), 'must be a P-256 public key from "npm run push:keys"').default(''),
    VAPID_PRIVATE_KEY: z.string().refine((s) => !s || Buffer.from(s, 'base64url').length === 32, 'must be a P-256 private key from "npm run push:keys"').default(''),
    VAPID_SUBJECT: z.string().regex(/^((mailto:|https:\/\/).+)?$/, 'must start with mailto: or https://').default(''),
    // Optional virus scanner for uploads: tcp://host:3310 of a clamd server. Uploads are refused while it cannot answer.
    CLAMAV_URL: z.string().regex(/^(tcp:\/\/[^/]+)?$/, 'must look like tcp://host:3310').default(''),
  })
  .refine((e) => !e.MONGODB_DB_NAME || e.MONGODB_DB_NAME === DATABASES[e.NODE_ENV], { path: ['MONGODB_DB_NAME'], message: 'does not belong to this NODE_ENV. Use GatePassesManagementSystem (production), ..._dev (development) or ..._test (test)' })
  .refine((e) => e.NODE_ENV !== 'production' || e.MONGODB_URI.startsWith('mongodb+srv:') || /[?&]tls=true/.test(e.MONGODB_URI), { path: ['MONGODB_URI'], message: 'must use TLS in production' })
  .refine((e) => !e.SMTP_URL || (/^smtps?:/.test(e.SMTP_URL) && URL.canParse(e.SMTP_URL) && e.MAIL_FROM), { path: ['SMTP_URL'], message: 'must start with smtp:// or smtps://, and MAIL_FROM must be set too' })
  .refine((e) => new Set([!e.MICROSOFT_TENANT_ID, !e.MICROSOFT_CLIENT_ID, !e.MICROSOFT_CLIENT_SECRET]).size === 1 && (!e.MICROSOFT_CLIENT_ID || e.MAIL_FROM), { path: ['MICROSOFT_CLIENT_ID'], message: ', MICROSOFT_TENANT_ID, MICROSOFT_CLIENT_SECRET and MAIL_FROM must be set together' })
  .refine((e) => !e.GOOGLE_CLIENT_ID === !e.GOOGLE_CLIENT_SECRET, { path: ['GOOGLE_CLIENT_ID'], message: 'and GOOGLE_CLIENT_SECRET must be set together' })
  .refine((e) => !e.VAPID_PUBLIC_KEY === !e.VAPID_PRIVATE_KEY && !e.VAPID_PUBLIC_KEY === !e.VAPID_SUBJECT, { path: ['VAPID_PUBLIC_KEY'], message: ', VAPID_PRIVATE_KEY and VAPID_SUBJECT must be set together' })
  .safeParse(process.env);

if (!env.success) {
  console.error('Invalid environment configuration:\n' + z.prettifyError(env.error));
  process.exit(1);
}
/** APP_URL may list several comma-separated origins (for example a LAN name and an IP); the first is canonical. */
const origins = env.data.APP_URL.split(',').map((u) => new URL(u.trim()).origin);
export const config = {
  ...env.data, origins, appUrl: origins[0], secureCookies: origins[0].startsWith('https:'), dbName: DATABASES[env.data.NODE_ENV],
  gateMovements: env.data.ALLOW_GATE_MOVEMENTS ? env.data.ALLOW_GATE_MOVEMENTS === 'true' : env.data.DEPLOYMENT_MODE === 'local',
};

if (config.NODE_ENV === 'production' && !config.secureCookies) {
  console.error('APP_URL must use https in production.');
  process.exit(1);
}
