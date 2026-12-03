# Checks after installation

Run `bash scripts/verify-deployment.sh` first. Then check these by hand.

| # | Check | Result | Date, name |
|---|---|---|---|
| 1 | The sign-in page opens over HTTPS without a warning on a company phone and computer | | |
| 2 | A test pass goes from request to exit and return, with a real gate device | | |
| 3 | The pass page changes by itself when the pass is approved | | |
| 4 | The audit log shows the real addresses of devices, not the proxy's | | |
| 5 | Atlas allows only the server addresses | | |
| 6 | `APP_KEY` and `BACKUP_KEY` are in the password vault | | |
| 7 | A backup was [restored](backup-restore.md) into an empty database | | |
| 8 | Email arrives, if it is set up | | |
| 9 | No test accounts are active: `docker compose exec api node backend/src/database/check.ts users` | | |
| 10 | With a public server: the [two-server test](hybrid-testing.md) passed | | |
