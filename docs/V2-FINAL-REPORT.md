# GPMS V2 — final report for this pass

Branch `v2-upgrade` (from `main` at 183b787). Nothing was pushed, merged or deployed. No production data, credentials or
repository settings were touched. This report states only what was implemented and checked on this branch; everything
else from the V2 specification is listed under "Not done".

## 1. Deficiencies found

Full list with severity in [V2-AUDIT-REPORT.md](V2-AUDIT-REPORT.md). The two critical ones:

1. **Live monitor figures were wrong above 500 active passes.** Tiles were counted in the browser from a list cut at
   500. Measured on a local copy with 5,000 active passes of which 1,667 were overdue, the old screen showed **500
   overdue**.
2. **A security officer could verify and record their own movement.**

## 2. Improvements made

| Area | Change | Files |
|---|---|---|
| Live monitor | Counts by database aggregation over every active pass in the chosen gates/department; list paged (50, max 100); search by name, pass number, employee number, visitor company or vehicle number; filters gate, department, type, vehicle ownership, side, overdue. Old response fields kept. | `backend/src/workflows/movements.ts`, `frontend/src/features/gate.tsx` |
| Gate confirmation | Countdown from server `expiresAt` corrected by `serverTime`; confirm disabled at 0 with "Scan again" (re-verifies a looked-up pass, or returns to scanning); states *Movement Authorized (verified) → Confirmation Required → Recorded*; "Recorded" shown only after the server answers; one confirmation in flight; a lost answer says the movement may not be recorded and to scan again. | `frontend/src/features/gate.tsx`, `globals.css` |
| Own movement | Refused (`SELF_MOVEMENT`) when the officer is the pass holder, the responsible person/driver, or the subject of a guardroom record — at verify, at lookup and again at confirm. Registering a walk-in visitor is still allowed (found when an existing test failed on the first, broader rule). | `movements.ts`, `guardroom.ts`, `lifecycle.ts` |
| Admin MFA | Always required in production for administrative permissions; cannot be turned off while required. | `middleware/route.ts`, `modules/auth.ts` |
| Upload scanning | Optional ClamAV (`CLAMAV_URL=tcp://host:3310`), fail closed; status in `GET /health`. | `services/scan.ts`, `services/files.ts`, `config/config.ts`, `modules/operations.ts` |
| Phones | Employee tab bar Home / My Passes / New Pass / Notifications (unread) / Profile on ≤640 px; not shown to gate officers; safe-area aware; no horizontal overflow at 360 px. | `components/shell.tsx`, `globals.css` |
| Sinhala | 19 new texts translated; `npm run i18n:check` clean. | `shared/si.json` |
| Docs | Audit, plan, this report, changelog, API table, benchmark script, screenshots. | `docs/`, `scripts/bench-monitor.mjs` |

## 3. Migrations and compatibility

No data migration. No collection, field or index was changed. `GET /gate/monitor` returns the same fields plus
`counts` and `meta`; `active` is now one page. `POST /gate/verify` adds `serverTime` and `seconds`. New optional env var
`CLAMAV_URL` (empty = no scanning, as before).

## 4. Security changes

- Admin MFA mandatory in production (H1). **Effect on deploy:** administrators without MFA are shown the MFA set-up
  screen at their next sign-in and can do nothing else until it is done.
- Officers cannot record their own movement (C2).
- Virus scanning integration point (H3).
- Reviewed and unchanged: cookies, CSRF, CSP (API and web), session expiry, DB-backed login limits, audit hash chain.

## 5. Test results (actual, on this machine, 2026-12-17)

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run i18n:check` | 1489 texts, 0 missing, 0 placeholder mismatches (2 old unused entries) |
| `npm test` (backend, local MongoDB replica set) | Final run: **101 tests, 97 pass, 0 fail, 4 skipped** (the 4 PostgreSQL-import tests skip because PostgreSQL is not running here). An earlier run failed 3 visitor/guardroom tests because the first own-movement rule also counted the requester; the rule was narrowed to the person who passes the gate and a test for walk-in visitors was added. |
| `backend/tests/v2.test.ts` | 6/6: monitor with 620+ active passes (counts, paging without overlap, overdue filter, search, department), expiry → 410 with nothing recorded, repeated confirm → one movement, own-pass refusal (verify, lookup, confirm, guardroom) and walk-in visitor still allowed, admin cannot disable MFA, ClamAV clean/infected/down |
| `npm run build` | exit 0 |
| `npx playwright test --project=chrome --project=android-phone` | **72 passed** (8.1 min), see §5a |
| Browser review (built-in browser, local dev DB) | Gate: countdown 1:59 → expired state at 0:00 → Scan again → Record Exit → Recorded; monitor in Sinhala with correct counts; employee tab bar in Sinhala at 390 px; 360 px no page overflow. Screenshots in `docs/screenshots/v2/`. |

Note on the first baseline run: the hybrid multi-server test timed out once while files were being edited during the
run; run alone afterwards it passed 4/4.

### 5a. End-to-end

Playwright on its own isolated test database (API on 4100, built web app on 3100): Chrome desktop and Android
phone (Pixel 7) projects, 72 tests, all passed, including every role working completely in Sinhala and the gate
scan in Sinhala that must never record or repeat a movement. Firefox, WebKit, Edge and tablet projects were not run
in this pass.

## 6. Performance (local MongoDB 8, Windows laptop, median of 7 runs, `scripts/bench-monitor.mjs`)

| Active passes at one gate | V1 query | V1 rows sent | V1 overdue shown | V2 queries | V2 rows sent | V2 overdue shown | True overdue |
|---|---|---|---|---|---|---|---|
| 5,001 | 238.6 ms | 500 | 500 | 77.5 ms | 50 | 1,667 | 1,667 |
| 20,001 | 361.3 ms | 500 | 500 | 149.8 ms | 50 | 6,667 | 6,667 |

Query plan: `IXSCAN status_1_type_1`. A compound index `{ status, firstGateId, returnDueAt }` is a candidate; not
added until measured on a production-sized copy.

## 7. Screenshots

`docs/screenshots/v2/gate-verified-countdown.jpg`, `gate-verification-expired.jpg`, `gate-recorded.jpg`,
`monitor-sinhala.jpg`, `employee-phone-tabbar-sinhala.jpg`.

## 8. Not done in this pass (remaining V2 scope)

Everything in [V2-IMPLEMENTATION-PLAN.md](V2-IMPLEMENTATION-PLAN.md) marked ⬜, in particular: server autosave drafts,
templates, duplicate-as-draft, submission idempotency key, route preview, approval inbox SLA/drawer/return-for-correction/
escalation and the bulk-approval guard; full-screen kiosk mode and connectivity indicator; notification categories,
search and web push; new reports and saved filters; settings history/import/export; distributed limits for gate
verify/lookup; upload quarantine bucket; `APP_KEY` rotation procedure; typed DTOs and component splits; English and
Sinhala manual updates for the new gate states (manual wording "Movement Authorized" kept, so the manuals stay correct
but do not yet describe the countdown); browser review of every page per role; firefox/webkit/edge/tablet E2E runs;
CI fixes (CI history not readable without `gh auth`).

## 9. Company approvals and hardware tests still needed

1. Announce mandatory admin MFA before deploying.
2. ClamAV host (or written acceptance of no scanning).
3. Lockfile decision: `package-lock.json` is deleted in the working tree and `package-lockwb.json` is untracked; CI's
   `npm ci` needs a committed lockfile. Not changed by this work.
4. `gh auth login` so CI failures can be read; recommended branch protection on `main` (require CI, one review, no
   force-push) — not changed.
5. On-site tests with the real handheld scanners, gate camera, kiosk screen and network loss (see
   `docs/hardware-verification.md`), now including the countdown and "Scan again".
