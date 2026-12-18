# GPMS V2 — final report for this pass

Branch `v2-upgrade` (from `main` at 183b787). Deployed on 18 December 2026 with the owner's authorization: see section 10. The work before that touched nothing live. No production data, credentials or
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
| Requests | `POST /passes/:id/duplicate` (requester only, every check run again, new number, start in 10 min, same length); `clientKey` on create, unique per requester with a partial index, also safe when two copies arrive at once; a submit whose answer was lost: the form sees the 409 and checks the pass instead of showing an error (API unchanged: a second submit is still 409); unsaved-changes warning on the form. | `modules/passes.ts`, `database/migrate.ts`, `features/pass-form.tsx`, `features/passes.tsx` |
| Approval inbox | Most urgent first, with time left or late (step's escalation hours, else its reminder hours, never after the request closes by itself); counts and filters (late, passed on to me, type, department), search, order; review drawer; **Send back** with a mandatory comment: the pass becomes a draft again with its number, documents, history and earlier decisions, and resubmitting starts a new round at the first level. The different-approvers rule counts only the current round. Reminders and escalation already existed; escalation had no test of its effect and could add people without the approval right, now fixed and tested. | `workflows/approvals.ts`, `workflows/lifecycle.ts`, `jobs/jobs.ts`, `features/approvals.tsx` |
| Gate kiosk | **Full screen** (menus hidden, 52 px controls, Esc leaves); **Connected / No connection** from the live stream and `navigator.onLine`, red with the instruction to follow the emergency procedure. Verify and lookup limits now database-backed (`sharedLimit`). | `features/gate.tsx`, `providers/session.tsx`, `globals.css`, `workflows/movements.ts` |
| Notifications | Categories (requests and approvals, returns, gate, security), unread filter, search over title and text in both languages. | `shared/domain.ts`, `modules/operations.ts`, `features/settings.tsx` |
| Settings | Export without secrets (logo left out), import with the same checks as typing, a version check and a reason, change history. | `modules/operations.ts`, `features/settings.tsx` |
| Health | Last checked backup (written by `npm run db:backup` after its own check; warning after 26 h); audit chain result, checked daily by one server (lease) and by **Check**; virus scanner status. | `services/audit.ts`, `jobs/jobs.ts`, `database/backup.ts`, `modules/operations.ts` |
| Sinhala | 19 + 33 new texts translated; manuals (EN and SI) describe the countdown, Recorded/Next scan, own-pass rule, connection sign and full screen; `npm run i18n:check` clean. | `shared/si.json` |
| Docs | Audit, plan, this report, changelog, API table, benchmark script, screenshots. | `docs/`, `scripts/bench-monitor.mjs` |

## 3. Migrations and compatibility

No data migration. The fifth pass adds the collections `saved_items` and `push_devices` (created by `npm run db:init`; both need the role update below) and an optional `push` field on new notifications. Added: optional `clientKey` on new passes with a partial unique index `{requesterId, clientKey}` (only where `clientKey` is a string, so old passes are untouched), and collection `system_status` (two documents: `backup`, `audit`; not copied by backups). **On deploy:** run `npm run db:init` (builds the index, creates the collection), then `npm run db:role` and apply its privileges to the Atlas role `gpmsApplication` (`atlas customDbRoles update`); without the new right the health page and the daily audit check get *not authorized*. Approval inbox: `npm run migrate` (part of `db:init`) adds reference migration `006_send_back`, one notification text that is added only if missing; without it a request can be sent back but its requester gets no message. Passes get optional `sentBack` and `approvals[].round`; older records have neither and count as round 1. `GET /approvals` is now ordered by time left (`sort=starts` gives the old order). Earlier changes: no collection, field or index changed. `GET /gate/monitor` returns the same fields plus
`counts` and `meta`; `active` is now one page. `POST /gate/verify` adds `serverTime` and `seconds`. New optional env var
`CLAMAV_URL` (empty = no scanning, as before).

## 4. Security changes

- Admin MFA mandatory in production (H1). **Effect on deploy:** administrators without MFA are shown the MFA set-up
  screen at their next sign-in and can do nothing else until it is done.
- Officers cannot record their own movement (C2).
- Virus scanning integration point (H3), with a quarantine for files stored earlier.
- `APP_KEY` can be changed with `npm run key:rotate`. It stops before any change if the audit chain does not match.
- Push messages carry only the title, go only to the browser makers' own addresses, and stop at sign-out, suspension or when another person signs in.
- Reviewed and unchanged: cookies, CSRF, CSP (API and web), session expiry, DB-backed login limits, audit hash chain.

## 5. Test results (actual, on this machine, 2026-12-17)

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run i18n:check` | 1522 texts, 0 missing, 0 placeholder mismatches (2 old unused entries) |
| `npm test` (backend, local MongoDB replica set, restricted app role) | Second pass: **106 tests, 102 pass, 0 fail, 4 skipped** (PostgreSQL import tests; PostgreSQL not running). First run of the second pass failed 2: `workflow.test.ts` expects a second simultaneous submit to get 409 (my repeat-safe submit had changed that, so it was reverted and the form handles the 409 instead; assertion untouched), and `backup.test.ts` (the backup writes its status after its snapshot; `system_status` is now in the backup skip list like `leases`, and the test's mirrored skip list was updated to match). First pass: 101/97/0/4. |
| `backend/tests/v2.test.ts` | 11/11: the 6 first-pass tests plus draft `clientKey` (sequential and simultaneous, per requester), duplicate-as-draft (requester only, new number, future start, same length, no approvals copied, inactive reason refused), notification category/unread/search filters, settings export without secrets / import with unknown-key refusal and version conflict / history, health backup and audit status |
| Third pass (approval inbox, 2026-12-18) | `npm test`: **111 tests, 107 pass, 0 fail, 4 skipped** (PostgreSQL). New `backend/tests/approval-inbox.test.ts` 5/5. Typecheck and lint exit 0; 1558 texts, 0 missing. Checked in the browser in Sinhala at 1280 and 375 px. Playwright, Chrome and Android phone, full run: 72 passed, 2 failed (the Sinhala manager page, once per project): the new test left a request whose English purpose text the Sinhala check took for an untranslated label. The sample text was changed to the one the other tests use, the check was not; the inbox and all Sinhala tests then passed, **26/26**. The full set was not run again after that change. |
| Fifth pass (2026-12-18) | `npm test`: **129 tests, 125 pass, 0 fail, 4 skipped** (PostgreSQL). Typecheck and lint exit 0; 1620 texts, 0 missing. New tests: `saved`, `next-steps`, `protection`, `push` and `outage` (28 seconds without any answer from the database: the servers stay up and work again by themselves). The encryption of push messages gives the result printed in RFC 8291. |
| Fifth pass, Playwright | Chrome: 46 of 46 passed, now also at 360, 390 and 430 px with a contrast check, which found and fixed one unreadable label in dark mode. The other five, run after the deployment on the same code: **208 passed, 0 failed, 6 skipped** (Edge 45, Firefox 44, WebKit 44, Android phone 38, tablet 37). Skipped: the simulated camera outside Chrome, and push messages in Firefox, WebKit and on the tablet. Phones and tablets are simulated, not real devices. |
| `npm run build` | exit 0 |
| `npx playwright test --project=chrome --project=android-phone` | First pass **72 passed** (8.1 min); after the second pass again **72 passed** (9.9 min), see §5a |
| Browser review (built-in browser, local dev DB) | Gate: countdown 1:59 → expired state at 0:00 → Scan again → Record Exit → Recorded; monitor in Sinhala with correct counts; employee tab bar in Sinhala at 390 px; 360 px no page overflow. Screenshots in `docs/screenshots/v2/`. |
| Browser review, second pass (local dev DB, Sinhala) | Gate: green Connected sign; Full screen hides the menus and enlarges the controls; a simulated connection loss shows the red warning. Notifications: category tabs, search and unread filter. Settings: export/import/history panel. Health: database, scanner, backup and audit rows; the 26-hour backup warning shows because the dev database has no backup. |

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
added after measuring: on a temporary local database with 60,000 passes, 5,000 of them active at 4 gates, the monitor
queries for one gate took 15.1 ms without it and 7.1 ms with it (median of 25). The gain is too small to pay for another index now.

## 7. Screenshots

`docs/screenshots/v2/gate-verified-countdown.jpg`, `gate-verification-expired.jpg`, `gate-recorded.jpg`,
`monitor-sinhala.jpg`, `employee-phone-tabbar-sinhala.jpg`, `gate-kiosk-offline-sinhala.jpg`,
`notifications-categories-sinhala.jpg`, `settings-transfer-sinhala.jpg`, `health-backup-audit-sinhala.jpg`.

**Found by the new health check (dev database only):** the audit chain of the local dev database fails at record 1
(0 records checked). Its first record is dated 2026-12-03 and `.env` was last changed on 2026-12-05, so the most likely
cause is an `APP_KEY` change after those records were sealed. The tamper tests pass with a matching key. This is not
proven, and nothing was changed to hide it. A production database whose `APP_KEY` was ever changed would show the same
result, so check production once before relying on this alert.

## 8. Not done (remaining V2 scope)

Done in the second pass: duplicate-as-draft, draft `clientKey`, kiosk full screen and connection sign, notification
categories/search, settings export/import/history, health backup/audit status, database-backed gate limits, EN/SI
manual text for the gate screen. Done in the third pass: the approval inbox. Done in the fourth pass: the approval route preview (`GET /approval-route`), on the request form and
in the submit question of a draft. While a sent-back request is a draft, the
reports leave it out like any draft; its earlier decisions show again once it is resubmitted. Bulk approval does not exist in the system, so there is nothing to block.

Done in the fifth pass: autosave of unfinished requests and templates; "What to do next" on the dashboard; saved report
filters; approval turnaround and incident reports; quarantine for infected stored files; `npm run key:rotate`; push messages
(off until VAPID keys are set); shared types for the most used answers; the monitor index measured (below).

Still open:

- Upload progress bar. Uploads show that they are busy and can be repeated after an error.
- Typed answers for the other endpoints, splitting large page files, and a bundle analysis.
- Push messages were tested up to the browser maker's service, which the tests replace. Delivery to a real phone has not been
  tested, and the service worker was tested only in Chromium browsers (Chrome, Edge, Android size), not in Firefox or Safari.
- Safari and Android were tested with Playwright's WebKit and a phone-sized Chrome, not on real iPhones or Android phones.
- CI history (needs `gh auth`), the four PostgreSQL import tests (no PostgreSQL here), and the on-site tests in section 9.

## 9. Company approvals and hardware tests still needed

1. Announce mandatory admin MFA before deploying.
2. ClamAV host (or written acceptance of no scanning).
3. Lockfile: `package-lock.json` is present again in the working tree; `package-lockwb.json` is untracked and was not
   touched. Decide whether it should be deleted or kept.
4. `gh auth login` so CI failures can be read; recommended branch protection on `main` (require CI, one review, no
   force-push) — not changed.
5. Push messages: make VAPID keys for production (`npm run push:keys`) and decide the contact address, or leave them off.
6. On-site tests with the real handheld scanners, gate camera, kiosk screen and network loss (see
   `docs/hardware-verification.md`), now including the countdown and "Scan again".

## 10. Deployment on 18 December 2026

| Part | Result |
|---|---|
| Backup | Encrypted backup of the live database, 693 records, read back and checked |
| Live database | Migration `006_send_back` applied. Record counts before and after are the same, apart from one new message template and the new empty collections |
| GitHub `main` | 3a81aec |
| API on Render | Runs this version: it answers the new `/push` address |
| Web app on Vercel | Deployed from a clean copy of `main`. Sign-in page, service worker, app manifest and the connection to the API checked |

Not checked live: signing in, MFA set-up, making and approving a pass, uploads, email and push messages.
Vercel is not connected to this GitHub repository, so a push does not update the web app: it needs `vercel deploy --prod`.
GitHub's own checks did not start, because GitHub reports the account as locked for billing. SonarCloud's quality gate fails and has not been examined.
