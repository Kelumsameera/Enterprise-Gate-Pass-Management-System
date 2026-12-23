# Database on the factory server

Use this when the factory's network does not let the server reach MongoDB Atlas (outgoing port 27017), or when records must stay inside the company. The rest of the system works the same.

| | Atlas | This server |
|---|---|---|
| Internet fails | The gate uses the emergency procedure | The factory keeps working |
| The server's disk fails | Nothing is lost | **Everything since the last backup you copied elsewhere is lost** |
| Works together with a [public server](hybrid-deployment.md) | Yes | No |

## Set up

Do steps 1 to 3 of [Factory server](onpremise-deployment.md) first. `MONGODB_URI` may stay empty. Then, in the project folder on the Windows server:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\deploy\local-db.ps1
docker compose up -d --wait
```

The second command also starts the daily backup. The script makes the certificate, the accounts and their passwords, and prepares the database. It shows no passwords. Docker Desktop may ask to share folders of the project: choose **Yes**, and run the script again if it stopped. They are in `.env`; the earlier `.env` is kept as `.env.before-local-db`. Delete that file when everything works.

- The database has no open port. Only the containers of this project reach it, over TLS.
- The application's account cannot change history. The backup account can only read, and note when the last backup was made.
- The owner's address is also in `.env`, so protect the Windows account of this server.

## Backups are your task now

1. Put `APP_KEY` and `BACKUP_KEY` from `.env` in the company password vault.
2. Copy the folder `backups` to **another** machine every day.
3. Practise a [restore](backup-restore.md) before real use.

**Never run `docker compose down -v`, and never delete the volume `gpms_mongo`.** Both erase every record.
