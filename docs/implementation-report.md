# Implementation report

**Date:** 3 December 2026. **Version:** 1.0.0.

**Status:** the application is complete and tested on a development computer. It has **not** been deployed. Production use still needs a trial installation, user acceptance testing and company approval.

## Completed

- Sign-in with optional authenticator app, accounts, roles and permissions, sessions
- Employee, visitor, material, asset and vehicle passes, with documents
- Configurable approval workflows, delegation, reminders and escalation
- QR codes, camera and handheld scanning, manual lookup, entry and exit records, partial returns
- Dashboards by role, live monitor, incidents, in-app notifications and email
- Reports in Excel, PDF and CSV; employee import and export
- Tamper-evident audit log, settings and system health
- Custom UI library, light and dark, for desktop and phone
- Container, proxy, backup and continuous integration files; all documentation

## Files

The project started from an empty folder, so every file is new. [Architecture](architecture.md) lists where things are. No existing company data or system was changed.

**Database migrations:** `001_schema.sql` (structure), `002_reference_data.sql` (roles, permissions, default workflows and settings).

**Additional dependencies:** listed with reasons in [Architecture](architecture.md#dependencies).

## Results

| Check | Result |
|---|---|
| Type checking, lint, production web build | Pass |
| Backend tests (real PostgreSQL, restricted account) | 38 of 38 pass |
| Browser tests (Chrome) | 8 of 8 pass |
| Accessibility rules, 25 role and page combinations, light and dark | No violations |
| Backup and restore | Every table row and a stored file match after restore |
| Known vulnerabilities in dependencies | 0 |
| Security review | Developer review and automated tests; see [Security](security.md) |

### Speed with 200,000 past passes

Measured on the development computer, with the API and database on the same machine.

| Action | Median | 95% within |
|---|---|---|
| QR verification | 16 ms | 29 ms |
| QR verification, 20 at once | 156 ms | 499 ms |
| Manager dashboard | 205 ms | 221 ms |
| Pass list | 83 ms | 192 ms |
| Pass search | 347 ms | 430 ms |
| Pass list, 50 at once | 743 ms | 2,254 ms |

## Not verified

- **Docker, Compose, nginx and TLS.** The files are written but have never been run. Docker was not available.
- **Real email delivery,** because no mail server was provided.
- **Real gate devices,** including cameras and handheld scanners. Tests typed the scanned code in.
- **Continuous integration,** because there is no repository yet.
- Screen readers and browsers other than Chrome.

## Known limitations

- SMS and browser push notifications are not built.
- Automatic HR sync, RFID, access control and gate hardware are not built. No code can open a gate.
- Old personal and audit data is never deleted automatically.
- Multi-factor sign-in cannot be made compulsory.
- The API runs as one process.

## Before production

1. Answer the [eleven open decisions](SRS.md#decisions-needed).
2. Install on a test server and complete the [deployment checklist](deployment.md#checklist-before-real-use).
3. Restore a backup on a second server.
4. Run user acceptance testing with every role, at a real gate.
5. Have the Head of Security approve the [emergency procedure](emergency-gate-procedure.md).
6. Commission an independent security test.
7. Obtain company approval.
