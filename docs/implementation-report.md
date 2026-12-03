# Implementation report

**Date:** 3 December 2026. **Project:** Gate Pass Management System, continued in its existing project folder. Nothing was rebuilt.

**Result:** the application works in tests on a development computer. It also runs on [Vercel](vercel-deployment.md) and [Render](render-deployment.md) for trying out, with an empty database. It is **not in use** and is [not ready for production](production-readiness.md).

## Requirements

| Requirement | State | Evidence |
|---|---|---|
| Eight gate pass types | Implemented and verified | `pass-types.test.ts`, browser tests |
| Company and hired vehicles, with both meter readings | Implemented and verified | 45,250 to 45,385.5 gives 135.5 km. Missing and lower readings are refused |
| Vehicle and distance reports | Implemented and verified | The total grows only when a journey is completed |
| Approvals by executive, manager and General Manager | Implemented and verified | `workflow.test.ts` |
| Temporary guardroom records only inform people | Implemented and verified | No approval, no QR code, refused as a pass. Managers and HR are told |
| Who is informed | Implemented and verified | Rules by department, gate and reason, under Settings |
| Finding a pass without its QR code | Implemented and verified | Employee, vehicle and pass number. Approval is checked again when the movement is confirmed |
| Settings in one place | Implemented and verified | Two administrators cannot overwrite each other. Others are refused |
| My Profile with photo | Implemented and verified | `profile.test.ts`, with six roles. Protected fields and other people's photos refused |
| Two people or servers acting at once | Implemented and verified | One of two approvals wins; twenty scans at once record one movement |
| Account requests, approved by HR or an administrator | Implemented and verified | `registration.test.ts`, browser tests |
| Google sign-in | Implemented but not verified | Tested with a stand-in. Needs a real [Google client](google-sign-in.md) |
| Permissions for one person, earlier passes, department limits | Implemented and verified | API and browser tests |
| English and Sinhala | Implemented and verified | All 1,470 texts translated. Wording not checked by a native reviewer |
| User guide in the app, in both languages | Implemented and verified | Browser tests |
| Old records | Implemented and verified | Old passes keep their number, history and QR code. No reading is invented |
| Copy from PostgreSQL to MongoDB | Implemented and verified | Copy compared record by record, with test data only |
| Email | Implemented but not verified | Tested with a local mail server only |
| Factory and public server sharing one database | Implemented but not verified | Several API processes tested on one computer, not on real servers |
| Web app on Vercel, API on Render | Partially implemented | Both run and reach the database. Signing in there has not been tested, and the plans are free ones |
| Docker, nginx, HTTPS on a company server, Coolify | Blocked by environment | Files written, never run |
| Cameras, scanners and other gate devices | Blocked by environment | A simulated camera and typed codes were used |
| User acceptance | Awaiting organizational approval | [Checklist](uat-checklist.md) ready |
| Company policies | Awaiting organizational approval | [25 open questions](business-policy-decisions.md) |
| Independent security test | Not implemented | Has to be ordered |

## Test results

All of these ran in a fresh clone from GitHub (commit `fc4ad82`), after `npm ci`. After that, documents and hosting settings changed, and the API now takes the visitor's address from the Vercel web app.

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run lint`, `npm run i18n:check`, `npm run build` | Pass |
| `npm test`, on a real MongoDB with restricted rights | 93 of 93 pass, including one added after the clone test |
| Browser tests: Chrome | 40 of 40 pass |
| Edge | 39 pass, 1 does not apply |
| Firefox | 39 pass, 1 does not apply |
| WebKit, the engine of Safari | 39 pass, 1 does not apply |
| Android phone size, tablet size | 32 of 32 pass on each |

In an earlier full run, one test failed in Firefox and WebKit: a visitor's entry at the gate. In Firefox it left the page before the entry was saved, and it now waits. In WebKit the list of people did not open once, and the cause was not found. It has passed every time since, in both.

### Speed with 200,000 past passes

Measured on the development computer, with a local database.

| Action | Median | 95% within |
|---|---|---|
| QR verification | 34 ms | 57 ms |
| 20 officers scanning and recording at once | 380 ms | 474 ms |
| Manager dashboard | 115 ms | 183 ms |
| Pass list, 50 people at once | 227 ms | 320 ms |
| Pass search by number | 17 ms | |
| Text search that finds nothing | 1,400 ms | |
| Excel report of 30 days | 2,770 ms | 3,940 ms |

## What changed

- **Database:** updates `001` to `005` add to the database and delete no records. New collections include `vehicles` and `account_requests`. [Full list](database.md)
- **Approvals:** goods, scrap and shipments now end with the General Manager. Requests already in progress keep their old steps.
- **Files:** every new and changed area is in the [list of changes](CHANGELOG.md), and [Architecture](architecture.md#where-things-are) shows where it is.
- **New packages:** `react-icons` and `react-hot-toast`, as requested. [Reasons](architecture.md#dependencies)
- **Pictures:** [all screenshots](screenshots/README.md)

## Known limits

- A text search that finds nothing is slow with very many passes.
- Uploaded files are not scanned for viruses.
- Without internet or the database, no pass can be checked. The gate uses the [emergency procedure](emergency-gate-procedure.md).
- SMS, push notifications, HR system links and gate hardware control are not built.
- Official and personal passes both count toward a department's limit.

## Still to do by hand

The steps and who does them are in [production readiness](production-readiness.md).
