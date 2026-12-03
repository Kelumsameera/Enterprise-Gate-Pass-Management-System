# Copy the old PostgreSQL data

The copy only reads PostgreSQL. Keep the old database until the company approves its retirement.

**State:** tested with made-up data on a local MongoDB. No company records have been copied to Atlas.

1. Get written approval to store the records in Atlas.
2. Stop the old application, so nothing changes during the copy. Back up PostgreSQL.
3. In `.env`, set `POSTGRES_SOURCE_URL`, `POSTGRES_SOURCE_FILES` (the old folder of uploaded files), and the **original** `APP_KEY`.
4. Check everything. This writes nothing:
   ```bash
   npm run db:migrate:dry-run
   ```
5. Copy into the empty database that belongs to your `NODE_ENV`:
   ```bash
   npm run db:migrate -- --target <database name> --authorised-by "<name, date>"
   ```

The command compares both sides at the end and writes a report. If it is interrupted, run it again. It refuses a database that is already in use, and damaged files.

Passes keep their numbers, history and QR codes. People keep their passwords. The ten test accounts are suspended in production. Everyone must sign in again.

**To go back** before anyone uses the new system, start the old application again: its data is unchanged.
