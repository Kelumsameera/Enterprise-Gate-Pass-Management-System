// Sign-in with a Google account that is already connected to a user. Google proves who it is; approval stays with the company.
import { z } from 'zod';
import { c, tx } from '../database/db.ts';
import { route } from '../middleware/route.ts';
import { sharedLimit } from '../middleware/rate-limit.ts';
import { audit } from '../services/audit.ts';
import { emit } from '../services/events.ts';
import { begin, finish, forget, googleConfigured, recall, remember } from '../services/google.ts';
import { getSettings } from '../services/settings.ts';
import { AppError, conflict } from '../utils/errors.ts';
import { consumeMfa, enter, failed, isOpen } from './auth.ts';

/** A page of this site, never another one. */
const inside = (next: string) => { const u = new URL(URL.canParse(next, 'http://x') ? next : '/', 'http://x'); return u.origin === 'http://x' ? (u.pathname + u.search + u.hash).replace(/^\/+/, '/') : '/'; };

route('POST /auth/google', {
  summary: 'Start signing in with Google; returns the address to open', public: true, body: z.object({ next: z.string().max(500).default('/') }),
  handler: async ({ body, req, res, ip }) => {
    await sharedLimit('google:' + ip, 60, 300);
    if (!googleConfigured()) throw conflict('Google sign-in is not set up.');
    return { url: begin(req, res, inside(body.next)) };
  },
});

route('GET /auth/google/callback', {
  summary: 'Google sends the browser back here', public: true, query: z.object({ state: z.string().max(500).catch(''), code: z.string().max(4000).catch('') }),
  handler: async ({ query: q, req, res, ip, requestId }) => {
    const note = googleConfigured() ? recall(req, 'start') : null;
    forget(res, 'start');
    if (!note) return res.redirect('/login?google=failed');
    const go = (path: string) => res.redirect(note.origin + path), next = note.next === '/' ? '' : '&next=' + encodeURIComponent(note.next);
    const g = await finish(note, q.state, q.code).catch((e) => { console.error(JSON.stringify({ level: 'warn', msg: 'Google sign-in failed', error: String(e.message).slice(0, 200), requestId })); return null; });
    if (note.linkUserId) {
      const me = res.locals.session?.user;
      if (!g || me?.id !== note.linkUserId) return go('/profile?google=failed');
      const done = await tx(async (t) => {
        if (await c.users.findOne({ googleSub: g.sub, _id: { $ne: me.id } }, t.o)) return false;
        await c.users.updateOne({ _id: me.id }, { $set: { googleSub: g.sub, updatedAt: new Date() } }, t.o);
        await emit(t, 'ACCOUNT_SECURITY', [me.id], { note: 'A Google account was connected. You can sign in with it.' });
        await audit(t, { user: me, ip, requestId }, 'auth.google_connected', 'user', me.id);
        return true;
      });
      return go(`/profile?google=${done ? 'connected' : 'taken'}`);
    }
    if (!g) return go('/login?google=failed' + next);
    const u = await c.users.findOne({ googleSub: g.sub });
    if (!u) {
      if (!getSettings()['auth.registration']) return go('/login?google=unknown' + next);
      remember(res, 'register', g, 30);
      return go('/register?google=1');
    }
    if (!isOpen(u)) { await failed(u, { ip, requestId, user: { id: u._id } }, 'locked or inactive'); return go('/login?google=closed'); }
    if (u.mfaEnabled) { remember(res, 'code', { userId: u._id, sub: g.sub }, 5); return go('/login?google=code' + next); }
    await enter(u._id, req, res, requestId, 'google');
    go(note.next);
  },
});

route('POST /auth/google/code', {
  summary: 'Second step after Google, for accounts with multi-factor sign-in', public: true, body: z.object({ code: z.string().trim().min(1).max(10) }),
  handler: async ({ body, req, res, ip, requestId }) => {
    await sharedLimit('login:' + ip, 30, 300);
    const note = recall(req, 'code'), u = note && (await c.users.findOne({ _id: note.userId, googleSub: note.sub }));
    if (!u || !u.mfaEnabled) throw new AppError(401, 'GOOGLE_EXPIRED', 'The Google sign-in took too long. Start again.');
    const actor = { ip, requestId, user: { id: u._id } };
    if (!isOpen(u)) throw await failed(u, actor, 'locked or inactive');
    if (!(await consumeMfa(u as any, body.code))) throw await failed(u, actor, 'wrong code');
    forget(res, 'code');
    await enter(u._id, req, res, requestId, 'google');
    return { ok: true };
  },
});
