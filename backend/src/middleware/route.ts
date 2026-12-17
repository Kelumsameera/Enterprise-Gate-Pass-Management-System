// Route registry. Every endpoint is declared through route(), which requires authentication
// unless `public` is set, checks permissions, validates input and feeds the OpenAPI document.
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config/config.ts';
import { AppError, forbidden, notFound } from '../utils/errors.ts';
import { safeEqual } from '../utils/crypto.ts';
import { loadSession, type User } from './session.ts';
import { getSettings } from '../services/settings.ts';
import { limit } from './rate-limit.ts';
import { Page } from './page.ts';

/** Plain wording for checks without their own message. */
z.config({ customError: (i) => ((i.code === 'invalid_type' && (i.input === undefined || i.input === null)) || (i.code === 'too_small' && i.origin === 'string' && i.minimum === 1) ? 'Required' : i.code === 'too_big' ? 'Too long or too large' : 'Check this value') });

export interface Ctx<B = any, Q = any> {
  user: User;
  body: B;
  query: Q;
  req: Request;
  res: Response;
  requestId: string;
  ip: string;
  /** Numeric path parameter. */
  id: (name?: string) => number;
}
export type Actor = Pick<Ctx, 'requestId' | 'ip'> & { user?: Pick<User, 'id'> };

interface Def<B, Q> {
  summary: string;
  public?: boolean;
  /** The user needs at least one of these. */
  perm?: string | string[];
  body?: z.ZodType<B>;
  query?: z.ZodType<Q>;
  /** Accept a raw upload up to this many bytes. */
  upload?: number;
  handler: (ctx: Ctx<B, Q>) => Promise<unknown> | unknown;
}
export const router = express.Router();
const registry: { method: string; path: string; def: Def<any, any> }[] = [];
const json = express.json({ limit: '256kb' });

/** Permissions that control the system itself. */
export const ADMINISTRATIVE = ['user.manage', 'role.manage', 'settings.manage', 'workflow.manage', 'audit.view', 'gate.manage', 'retention.manage'];
/** True in production whatever the setting says: an administrator account must not depend on a password alone. */
export const adminMfaRequired = () => config.NODE_ENV === 'production' || getSettings()['auth.require_admin_mfa'];
export const mfaMissing = (u: User) => adminMfaRequired() && !u.mfaEnabled && ADMINISTRATIVE.some((k) => u.permissions.includes(k));
export const can = (u: User, p: string | string[]) => (Array.isArray(p) ? p : [p]).some((k) => u.permissions.includes(k));

export function route<B = undefined, Q = undefined>(spec: `${'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'} ${string}`, def: Def<B, Q>) {
  const [method, path] = spec.split(' ');
  registry.push({ method, path, def });
  const parser = def.upload ? express.raw({ type: () => true, limit: def.upload }) : json;
  const guard = async (req: Request) => {
    const ip = req.ip ?? '';
    if (method !== 'GET') {
      const origin = req.get('origin');
      if (origin && !config.origins.includes(origin)) throw new AppError(403, 'BAD_ORIGIN', 'Request origin is not allowed.');
    }
    const session = await loadSession(req);
    if (!def.public) {
      if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in.');
      if (method !== 'GET' && !safeEqual(req.get('x-csrf-token') ?? '', session.csrfToken))
        throw new AppError(403, 'CSRF', 'Security token is missing or expired. Refresh the page and try again.');
      if (!path.startsWith('/auth/') && mfaMissing(session.user)) throw new AppError(403, 'MFA_SETUP_REQUIRED', 'Turn on multi-factor sign-in to continue.');
      if (def.perm && !can(session.user, def.perm)) throw forbidden();
    }
    limit(`api:${session ? 'u' + session.user.id : ip}`, 900, 60);
    return session;
  };
  const run = async (req: Request, res: Response) => {
    const parse = (schema: z.ZodType | undefined, value: unknown) => {
      if (!schema) return undefined;
      const r = schema.safeParse(value);
      if (r.success) return r.data;
      throw new AppError(422, 'VALIDATION', 'Some fields need attention.',
        r.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })));
    };
    const out = await def.handler({
      user: res.locals.session?.user, req, res, ip: req.ip ?? '', requestId: res.locals.requestId,
      body: (def.upload ? req.body : parse(def.body, req.body ?? {})) as B,
      query: parse(def.query, req.query) as Q,
      id: (name = 'id') => {
        const n = Number(req.params[name]);
        if (!Number.isSafeInteger(n) || n < 1) throw notFound();
        return n;
      },
    });
    if (res.headersSent) return;
    if (out === undefined) res.status(204).end();
    else if (out instanceof Page) res.json({ data: out.rows, meta: out.meta });
    else res.json({ data: out });
  };
  // Authentication runs before the body is read.
  router[method.toLowerCase() as 'get'](path,
    async (req, res, next) => { res.locals.session = await guard(req); next(); }, parser, run);
}

export const pageQuery = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
};

export function openApi() {
  const paths: any = {};
  for (const { method, path, def } of registry) {
    const params = [...path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
    const q: any = def.query && z.toJSONSchema(def.query, { io: 'input', unrepresentable: 'any' });
    (paths['/api/v1' + path.replace(/:(\w+)/g, '{$1}')] ??= {})[method.toLowerCase()] = {
      summary: def.summary,
      tags: [path.split('/')[1]],
      security: def.public ? [] : [{ session: [], csrf: [] }],
      ...(def.perm && { 'x-permissions-any-of': [def.perm].flat() }),
      parameters: [...params, ...Object.entries(q?.properties ?? {}).map(([name, schema]) => ({ name, in: 'query', schema }))],
      ...((def.body || def.upload) && {
        requestBody: { content: def.upload ? { 'application/octet-stream': {} }
          : { 'application/json': { schema: z.toJSONSchema(def.body!, { io: 'input', unrepresentable: 'any' }) } } },
      }),
      responses: { 200: { description: 'Success: { data, meta? }' }, default: { description: 'Error: { error: { code, message, details?, requestId } }' } },
    };
  }
  return {
    openapi: '3.1.0', info: { title: 'Gate Pass Management System API', version: '1.0.0' }, paths,
    components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'gpms_session' }, csrf: { type: 'apiKey', in: 'header', name: 'X-CSRF-Token' } } },
  };
}
