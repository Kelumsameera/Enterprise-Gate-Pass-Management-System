// "Sign in with Google" (OpenID Connect, authorization code with PKCE). Optional: off until both Google settings exist.
import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../config/config.ts';
import { readCookie } from '../middleware/session.ts';
import { decrypt, encrypt, randomToken, safeEqual, sha256url } from '../utils/crypto.ts';

export const googleConfigured = () => !!config.GOOGLE_CLIENT_ID;
export interface GoogleAccount { sub: string; email: string; name: string }

/** Short-lived, encrypted notes that travel in the browser between the steps. One browser, one purpose. */
interface Notes {
  start: { state: string; nonce: string; verifier: string; origin: string; next: string; linkUserId: number | null };
  code: { userId: number; sub: string };
  register: GoogleAccount;
}
const name = (k: keyof Notes) => `${config.secureCookies ? '__Host-' : ''}gpms_google_${k}`;
const options = { httpOnly: true, secure: config.secureCookies, sameSite: 'lax' as const, path: '/' };
export const forget = (res: Response, kind: keyof Notes) => { res.clearCookie(name(kind), options); };
export function remember<K extends keyof Notes>(res: Response, kind: K, note: Notes[K], minutes: number) {
  res.cookie(name(kind), encrypt(JSON.stringify({ kind, until: Date.now() + minutes * 60_000, note })), { ...options, maxAge: minutes * 60_000 });
}
export function recall<K extends keyof Notes>(req: Request, kind: K): Notes[K] | null {
  try {
    const v = JSON.parse(decrypt(decodeURIComponent(readCookie(req, name(kind)) ?? '')));
    return v.kind === kind && v.until > Date.now() ? v.note : null;
  } catch { return null; }
}

const back = (origin: string) => `${origin}/api/v1/auth/google/callback`;
/** Remembers this browser and returns Google's address to send it to. */
export function begin(req: Request, res: Response, next: string, linkUserId: number | null = null) {
  const given = req.get('origin') ?? '', origin = config.origins.includes(given) ? given : config.appUrl;
  const note = { state: randomToken(), nonce: randomToken(), verifier: randomToken(48), origin, next, linkUserId };
  remember(res, 'start', note, 10);
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: config.GOOGLE_CLIENT_ID, redirect_uri: back(origin), response_type: 'code', scope: 'openid email profile',
    state: note.state, nonce: note.nonce, code_challenge: sha256url(note.verifier), code_challenge_method: 'S256', prompt: 'select_account' });
}

const claims = z.object({ iss: z.enum(['https://accounts.google.com', 'accounts.google.com']), aud: z.string(), exp: z.number(), nonce: z.string(), sub: z.string().min(1).max(255),
  email: z.email().max(200), email_verified: z.literal(true), name: z.string().max(200).default('') });
/** Exchanges the code for the person's identity. The answer comes straight from Google over TLS, so its signature adds nothing (OpenID Connect Core 3.1.3.7). */
export async function finish(note: Notes['start'], state: string, code: string): Promise<GoogleAccount> {
  if (!code || !safeEqual(state, note.state)) throw new Error('state does not match');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ code, client_id: config.GOOGLE_CLIENT_ID, client_secret: config.GOOGLE_CLIENT_SECRET, redirect_uri: back(note.origin), grant_type: 'authorization_code', code_verifier: note.verifier }) });
  if (!r.ok) throw new Error(`Google answered ${r.status}`);
  const token = String(((await r.json()) as any).id_token), id = claims.parse(JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')));
  if (id.aud !== config.GOOGLE_CLIENT_ID || id.exp * 1000 < Date.now() || !safeEqual(id.nonce, note.nonce)) throw new Error('identity is not for this sign-in');
  return { sub: id.sub, email: id.email, name: id.name };
}
