# Data retention

**Nothing is deleted today.** Every policy is off until the company decides how long to keep each kind of record.

1. Legal and HR decide the number of days.
2. An administrator enters it under **Settings > Data retention** with the approval reference, and turns it on. The page shows how many records are past the limit.
3. IT runs the removal with the owner account. Without `--apply` it only reports:
   ```bash
   MONGODB_OWNER_URI='<owner address>' docker compose run --rm tools backend/src/jobs/retention.ts
   ```

Before removal, records are saved to an archive file, unless you turn that off.

**Always kept:** passes linked to a security incident, anything on legal hold, and unfinished passes.

**Not history:** unfinished copies of a request delete themselves after 30 days. Nobody else could see them, and the gate pass itself is not affected.

The app itself cannot delete history. Only this command can, and nothing runs it automatically.
