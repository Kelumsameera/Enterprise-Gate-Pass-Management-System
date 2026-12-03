# Backup and restore

A backup is one encrypted file with the whole database, uploaded files included. Each new file is read back and checked.

**Keep `BACKUP_KEY` and `APP_KEY` in the password vault, apart from the backups.** Without them a backup is useless. Copy the files to another machine every day.

| | Command |
|---|---|
| Back up now | `npm run db:backup` |
| Back up now, with Docker | `docker compose exec backup node backend/src/database/backup.ts backup` |
| Daily, with Docker | `docker compose --profile backup up -d` |

Files go to `backups`. Old ones are deleted only if you set `BACKUP_KEEP_DAYS`.

## Restore

Restoring only fills an **empty** database and never overwrites. Test data cannot be restored into production.

1. Use the original `APP_KEY` and `BACKUP_KEY`, and an owner account in `MONGODB_URI`.
2. Restore:
   ```bash
   npm run db:restore -- backups/<file> --target <empty database>
   ```
3. Sign in, open a pass with a document, then choose **Audit log > Check integrity**.

To replace a damaged production database, first move it out of the way in Atlas, with approval. The system cannot delete it for you.

## Practice

`npm test` makes a backup, restores it and compares the records. Do a real practice restore every three months and note how long it took. Atlas's own backups are useful as well, but they are not a second copy outside Atlas.
