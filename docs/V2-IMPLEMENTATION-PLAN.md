# GPMS V2 implementation plan

Branch: `v2-upgrade`. Rules: no rebuild, same stack (Next.js/React/TypeScript/Express/MongoDB), backward-compatible
data changes only, every business record, pass number, approval and audit entry preserved, English and Sinhala for every
visible text, no new runtime dependency unless it removes real risk. Nothing is pushed, merged or deployed without the
owner's approval.

Status key: ✅ done and tested on this branch · 🟡 partly done · ⬜ not started.

## Phase 1 — Audit ✅
`docs/V2-AUDIT-REPORT.md`.

## Phase 2 — Critical fixes and security
| Item | Status | Notes |
|---|---|---|
| Monitor counts by aggregation, pagination, search, gate/department/type/ownership/side/overdue filters | ✅ | `GET /gate/monitor`; response keeps `active`, `recent`, `today`, `approved` and adds `counts`, `meta`. Old clients still work (they get the first page). |
| Gate verify: server-clock countdown, expiry disables confirm, rescan, Verified / Confirmation Required / Recorded, success only after commit, single in-flight confirmation | ✅ | `serverTime` and `seconds` added to `POST /gate/verify`. |
| No duplicate or concurrent movements | ✅ (existing) | Already enforced by transaction + single-use verification; extra test for a double confirm. |
| Officers cannot record their own movement | ✅ | `SELF_MOVEMENT`; guardroom too. |
| Mandatory MFA for privileged admins | ✅ | Production always; admins cannot switch it off. Company announcement needed. |
| Upload malware-scan integration point | ✅ | `CLAMAV_URL`; fail closed. Files stored earlier are scanned by a job; infected ones are quarantined. |
| Shared (distributed) limits for gate verify/lookup | ✅ | `sharedLimit` (DB-backed, TTL) for `verify:` and `lookup:`; one counter for all servers. |
| Cookie/CSP/CSRF/session review | ✅ (review) | No change needed; documented in audit. |
| Secret management and key rotation | ✅ | `npm run key:rotate` (dry run first, resumable, proves and reseals the audit chain); steps in `docs/security.md`. |

## Phase 3 — UI/UX
| Item | Status |
|---|---|
| Employee mobile bottom nav (Home, My Passes, New Pass, Notifications, Profile) | ✅ |
| Existing: navy/teal theme, dark mode, collapsible sidebar, drawer, breadcrumbs, unread counts, skeleton/empty states, Sinhala font | ✅ (pre-existing) |
| Searchable nav, toasts audit, keyboard map, contrast pass at 360/390/430 px | ⬜ |

## Phase 4 — Workflows ✅ (one item left out)
Done: duplicate-as-draft (`POST /passes/:id/duplicate`, all checks run again, requester only); `clientKey` on create
(unique per requester, also under simultaneous requests); the form treats a 409 on a resent submit as done when the pass is no longer a draft; unsaved-changes warning on the form; approval inbox (filters, counts, time left, review drawer), **Send back** (the pass becomes a
draft again instead of getting a new `RETURNED` status, so lists, limits and reports needed no new status), escalation checked and limited
to people who may approve.
Also done: autosave of unfinished requests (its own encrypted collection `saved_items`, with a version check and a 30-day limit), templates, and the
"What to do next" list on the dashboard. Left out: an upload progress bar. Bulk approval does not exist in the system, so there is nothing to block.

The original text of this phase:

Employee "next action" dashboard; short vs multi-step forms; server autosave drafts (`PUT /passes/:id` on debounce with
version check); templates and duplicate-as-draft (`POST /passes/:id/duplicate`); upload progress/retry; idempotency key
on submit (`Idempotency-Key` header stored on the pass); route preview (✅ as `GET /approval-route`); approval inbox filters,
SLA countdown, drawer, return-for-correction status (`RETURNED` → editable draft, history kept); reminders/escalation in
`jobs/`; block bulk approval of high-risk types. Supporting documents stay optional.

## Phase 5 — Security kiosk 🟡
Done: **Full screen** button (menus hidden, 52 px controls, Esc leaves) and **Connected / No connection** indicator from
the live stream and `navigator.onLine`. The direction (Entry or Exit) is shown with the result of every check. Still ⬜: on-site test on the real kiosk hardware.

Full-screen `/gate?kiosk=1` layout, continuous scan (already: scanner keys go to the scan field, camera re-arms),
connectivity indicator from the live stream, larger touch targets, direction indicator, state colours/sounds (exist).

## Phase 6 — Notifications, reports, administration ✅
Done: categories, unread filter and search on `/notifications`; settings export without secrets / import with full
checks, version check and reason / change history; health shows last checked backup (warns after 26 h) and the audit
chain result (checked daily by a job, or on demand). Also done: push messages (off until the
company sets VAPID keys), saved report filters, approval turnaround and incident reports.

Categories and search on `/notifications`, web push (optional, needs VAPID keys from the company), saved report filters,
approval turnaround and incident reports, settings change history and export without secrets, health page with backup
and audit-integrity status.

## Phase 7 — Reliability and performance 🟡
- Index `{ status, firstGateId, returnDueAt }` for the monitor — measured, not added: with 5,000 active passes at 4
  gates (60,000 in all) the monitor queries for one gate took 15.1 ms without it and 7.1 ms with it. Too little to pay for one more index today.
- Factory-local authority and sync model: documented in `docs/hybrid-deployment.md` (one authoritative database,
  movements only on the factory server, fail closed). V2 decisions needed from the company are listed in
  `docs/V2-FINAL-REPORT.md`.
- Typed answers: `shared/api.ts` for the dashboard, approval inbox and route, saved items, push, reports, quarantine, health and
  preferences, checked on both sides. 🟡 The other endpoints are still untyped on the pages. Component splits and bundle analysis ⬜.

## Phase 8 — Testing 🟡
Backend V2 tests in `backend/tests/v2.test.ts`. Full suite, typecheck, lint, i18n and build run on this branch (results
in the final report). Playwright E2E run for Chrome and Android phone (72 passed); other browsers and a page-by-page browser review per role ⬜.

## Phase 9 — Documentation 🟡
This plan, the audit, `docs/V2-FINAL-REPORT.md`, CHANGELOG, API notes for changed endpoints.

## Decisions needed from the company
1. Announce mandatory MFA for administrators (all accounts with user/role/settings/workflow/audit/gate/retention rights).
2. Provide a ClamAV (clamd) host if virus scanning is wanted, or accept the risk in writing.
3. Lockfile: restore `package-lock.json` (CI's `npm ci` needs it) or replace it with `package-lockwb.json`.
4. GitHub CLI access so CI failures can be read; branch protection on `main` (recommended: require CI, one review,
   no force-push) — not changed by us.
5. Web push keys, SLA hours per pass type, escalation contacts, high-risk pass types that must never be bulk-approved.
