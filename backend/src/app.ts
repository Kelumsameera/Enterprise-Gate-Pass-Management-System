import { randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import express, { type NextFunction, type Request, type Response } from 'express';
import { config } from './config/config.ts';
import { router } from './middleware/route.ts';
import { sha256 } from './utils/crypto.ts';
import { AppError } from './utils/errors.ts';
import { parseLanguage, requestLanguage, tr } from './utils/language.ts';
import './modules/auth.ts';
import './modules/users.ts';
import './modules/google.ts';
import './modules/registration.ts';
import './modules/reports.ts'; // before organisation: /employees/export
import './modules/organisation.ts';
import './workflows/approvals.ts';
import './modules/passes.ts';
import './workflows/movements.ts';
import './modules/attachments.ts';
import './modules/saved.ts';
import './modules/push.ts';
import './modules/profile.ts';
import './workflows/guardroom.ts';
import './workflows/vehicles.ts';
import './modules/operations.ts';
import './modules/retention.ts';

const log = (o: object) => config.NODE_ENV !== 'test' && console.log(JSON.stringify({ time: new Date().toISOString(), ...o }));

/** Turns database constraint errors into safe messages; internals never reach the client. */
function translate(e: any): AppError | null {
  if (e instanceof AppError) return e;
  if (e.code === 11000) return new AppError(409, 'DUPLICATE', 'A record with the same unique value already exists.');
  if (e.code === 121) return new AppError(422, 'INVALID', 'A value is not allowed.');
  if (e.type === 'entity.too.large') return new AppError(413, 'TOO_LARGE', 'The upload is too large.');
  if (e.type?.startsWith('entity.') || e.type === 'encoding.unsupported') return new AppError(400, 'BAD_REQUEST', 'The request could not be read.');
  if (/^Mongo(ServerSelection|Network|WaitQueue|PoolCleared|Topology|NotConnected|Transaction)/.test(e.name) || e.hasErrorLabel?.('TransientTransactionError'))
    return new AppError(503, 'UNAVAILABLE', 'The system is busy or the database is unavailable. Try again shortly.');
  return null;
}

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.TRUST_PROXY);
app.use((req: Request, res: Response, next: NextFunction) => {
  const given = req.get('x-request-id') ?? '';
  const id = (res.locals.requestId = /^[\w-]{8,64}$/.test(given) ? given : randomUUID());
  res.set({ 'X-Request-Id': id, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' });
  const start = performance.now();
  res.on('finish', () => log({ level: 'info', requestId: id, method: req.method, path: req.path, status: res.statusCode, ms: Math.round(performance.now() - start), user: res.locals.session?.user.id }));
  requestLanguage.run({ lang: parseLanguage(req.get('accept-language')) }, next);
});
app.use((req, _res, next) => {
  const fromWeb = !!config.PROXY_SECRET && timingSafeEqual(Buffer.from(sha256(req.get('x-proxy-secret') ?? '')), Buffer.from(sha256(config.PROXY_SECRET)));
  // Only the web app knows the secret, so its word on the visitor's address is trusted. Hosts differ in how many proxies they add.
  const ip = req.get('x-client-ip');
  if (fromWeb && ip && isIP(ip)) Object.defineProperty(req, 'ip', { value: ip });
  const ok = !config.PROXY_SECRET || fromWeb || req.path.startsWith('/api/v1/health/');
  next(ok ? undefined : new AppError(403, 'BAD_ORIGIN', 'Request origin is not allowed.'));
});
app.use('/api/v1', router);
app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'This address does not exist.')));
app.use((e: any, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(e);
  const known = translate(e), requestId = res.locals.requestId;
  if (!known || known.status === 503) console.error(JSON.stringify({ level: 'error', requestId, error: e.message, stack: e.stack }));
  const { status, code, message, details } = known ?? new AppError(500, 'INTERNAL', 'Something went wrong. Try again, and quote the request ID if it continues.');
  const fields = Array.isArray(details) ? details.map((d) => (d?.message ? { ...d, message: tr(d.message) } : d)) : details;
  res.status(status).json({ error: { code, message: tr(message, known?.params?.what ? { what: tr(String(known.params.what)) } : known?.params), details: fields, requestId } });
});
