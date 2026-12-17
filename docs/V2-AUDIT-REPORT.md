# GPMS V2 audit report

Scope: the whole repository on `main` at commit 183b787 (Express + MongoDB API in `backend/src`, Next.js web app in
`frontend/src`, shared domain and Sinhala catalogue in `shared/`, docs, tests, Docker/Render/Vercel files and CI).
Date: 2026-12-17. Auditor: Claude Code session on branch `v2-upgrade`.

Classification: **Critical** = wrong gate decisions, wrong safety figures or a security hole that can be used now.
**High** = a security or reliability gap that needs a fix before V2 goes live. **Medium** = a real gap in usability,
operations or maintainability. **Low** = polish.

## What is already strong (keep it)

- Every endpoint goes through `route()` (`backend/src/middleware/route.ts`): authentication unless `public`, CSRF token
  on every write, origin check, permission check, zod validation, OpenAPI generation. Permissions are enforced on the
  server, not only hidden in the UI.
- Gate verification records nothing; a movement needs a fresh single-use verification by the same officer at the same
  gate, inside a MongoDB transaction with the pass locked (`lockPass`). A repeated confirmation returns the first
  movement. A test already shows 20 concurrent confirmations record one movement.
- A network failure at the gate is shown as "do not allow passage" (fail closed). `docs/emergency-gate-procedure.md`
  exists.
- Sessions: random token, only its SHA-256 stored, `__Host-` cookie with `HttpOnly`/`Secure`/`SameSite=Lax`, idle and
  absolute expiry read from settings, revocation on password change, background refreshes do not extend a session.
- Login, password-reset and MFA limits are counted in the database (`sharedLimit`) and hold across servers.
- Audit log is append-only for the application's database role and hash-chained (`services/audit.ts`, `POST /audit/verify`).
- Uploads: type decided from magic bytes, images re-encoded to drop metadata, size limits, at most 5 per pass.
- API sends a strict `default-src 'none'` CSP; the web app sends a per-request nonce CSP with `strict-dynamic`.
- Sinhala catalogue checked by `npm run i18n:check` over both front and back end.

## Findings

### Critical

| # | Finding | Where | Status in V2 |
|---|---|---|---|
| C1 | Live monitor tiles (employees outside, visitors inside, vehicles out, returnables open, **overdue**) were counted in the browser from a list cut at 500 rows. With more than 500 active passes the counts and the overdue figure were silently wrong, and passes beyond 500 could not be found. | `GET /gate/monitor` in `backend/src/workflows/movements.ts`; `Monitor` in `frontend/src/features/gate.tsx` | **Fixed**: counts by server-side aggregation, paginated list, search, gate/department/type/ownership/side/overdue filters. Test with 620+ active passes. |
| C2 | A security officer could verify and record **their own** gate movement (a pass they requested, hold, drive, or a guardroom record about themselves). | `decide()` in `movements.ts`; `workflows/guardroom.ts` | **Fixed**: refused with `SELF_MOVEMENT` at verify, lookup and confirm (also when the pass became theirs after the scan); guardroom record and its movement refused for the officer's own employee number. Tests added. |

### High

| # | Finding | Where | Status in V2 |
|---|---|---|---|
| H1 | MFA for administrators was a setting, off by default (`auth.require_admin_mfa: false`), so production admin accounts could rely on a password alone, and an admin could switch their own MFA off. | `middleware/route.ts`, `database/reference.ts`, `modules/auth.ts` | **Fixed**: always required in `NODE_ENV=production` for accounts with administrative permissions (the setting still controls dev/test); an admin under the requirement cannot turn MFA off. Existing admins are sent to the MFA set-up screen at next sign-in. **Company must announce this before deploy.** |
| H2 | Gate confirmation screen showed no time limit. The server refuses a verification after 120 s, so an officer could fill in counts and get a late "timed out" error; there was no rescan button and success was a transient toast. | `Movement` in `frontend/src/features/gate.tsx` | **Fixed**: countdown from the server's `expiresAt` corrected by the server clock (`serverTime`), confirm disabled at 0 with "Scan again", distinct *Verified → Confirmation Required → Recorded* states, "Recorded" shown only after the server commit, one confirmation in flight at a time. |
| H3 | No malware scanning of uploads. Magic-byte checks stop disguised types but not a malicious PDF. | `services/files.ts` | **Integration point added**: optional `CLAMAV_URL` (clamd INSTREAM). When configured, every stored file is scanned; infected → 422, scanner down → 503 (fail closed). Status in `GET /health`. **Needs a clamd server from the company.** A separate quarantine bucket is not implemented (files are only written after a clean scan). |
| H4 | High-volume rate limits (`limit()`, e.g. 900 req/min per user, gate verify 120/min) are per process memory, so they multiply with server count. | `middleware/rate-limit.ts` | Open. Login/password/MFA limits are already shared. Recommendation in the plan: move gate verify/lookup limits to `sharedLimit` or put a shared limiter at the reverse proxy. |
| H5 | CI history could not be inspected: `gh` is not authenticated on this machine, so failed runs were not read. CI uses `npm ci`, which needs `package-lock.json`; the working tree has the lockfile deleted (uncommitted, owner's change) and an untracked `package-lockwb.json`. | `.github/workflows/ci.yml` | Open — needs the owner's decision on the lockfile and `gh auth login`. |

### Medium

| # | Finding | Status |
|---|---|---|
| M1 | Many `any` types: about 206 occurrences in `frontend/src`, 137 in `backend/src`; API responses are untyped on the client. | Open (plan: typed DTOs in `shared/` for monitor, verify, pass detail first). |
| M2 | Large single-file feature components (`gate.tsx` ~290 lines of dense JSX, `pass-form.tsx`, `passes.tsx`). Hard to review. | Open (split plan in implementation plan). |
| M3 | No employee mobile bottom navigation; phones rely on the drawer. | **Fixed**: Home / My Passes / New Pass / Notifications (unread) / Profile bar on ≤640 px for non-gate users, safe-area aware, hidden in print. |
| M4 | No server-side autosave drafts, templates, duplicate-as-draft, approval route preview, return-for-correction, SLA countdown, bulk-approval guard in the UI. Some exist partly (drafts are saved explicitly). | Open — see plan phases 4–5. |
| M5 | Notification centre has no categories/search; no web push; email retry exists (`email.nextAttemptAt`). | Open. |
| M6 | Reports: CSV/XLSX/PDF exist for several reports; saved filters, approval-turnaround and incident reports, monthly roll-ups are missing. | Open. |
| M7 | System health lacks backup status and audit-integrity result in one place (audit verify is a separate call). Virus-scanner status added. | Partly fixed. |
| M8 | Monitor department filter: previously absent. | **Fixed** (C1). |
| M9 | Settings: no change history view, no import/export without secrets. Settings changes are audited with before/after values. | Open. |

### Low

| # | Finding | Status |
|---|---|---|
| L1 | Two translations no longer used (`Optional`, `Supporting documents`). | Open (harmless). |
| L2 | `shared/si.json` had mixed indentation after the last commit. | Normalised while adding V2 strings. |
| L3 | `frontend/AGENTS.md` is the block written by `next dev`; no project-specific agent notes. | Left as is. |

## Infrastructure and documents reviewed

Docker (`docker-compose.yml`, `.coolify.yml`, `backend/Dockerfile`), Render (`render.yaml`), Vercel docs, CI workflow,
backup/restore (`database/backup.ts`, tested), retention (`services/retention.ts`, tested), hybrid deployment model
(factory server records movements, public server cannot — enforced by `config.gateMovements`, tested in
`tests/hybrid.test.ts`). These are consistent with each other; no change was needed for V2's critical fixes.

## Not verifiable here

- Real handheld scanners, gate cameras, kiosks and network loss at the factory gate (hardware tests in
  `docs/hardware-verification.md` remain to be done on site).
- GitHub Actions results (no `gh` authentication).
- Production MongoDB Atlas, SMTP, ClamAV — no credentials used or requested.
