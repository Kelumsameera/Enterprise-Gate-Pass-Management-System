# Deployment

> Nothing here has been run on a real server. Docker, HTTPS, Vercel and a public API server were not available during development. Start with a test installation.

| You want | Read |
|---|---|
| The system inside the factory. **Start here** | [Factory server](onpremise-deployment.md) |
| People to request and approve from outside as well | First the factory server, then [Factory and public together](hybrid-deployment.md) |

Both need a [MongoDB Atlas database](mongodb-atlas-setup.md). The factory server alone can also use a [database of its own](local-database.md). Afterwards, complete the [checks after installation](deployment-verification.md).

## Update

The factory server can do this by itself after each commit to `main`: [Automatic deployment](automatic-deployment.md). By hand:

1. Make a [backup](backup-restore.md).
2. Copy the new version over the old one. Keep `.env`, `infrastructure/nginx/certs` and `backups`.
3. Update the database with the owner account, then start the new version:
   ```bash
   docker compose build
   MONGODB_OWNER_URI='<owner address>' docker compose run --rm tools backend/src/database/migrate.ts
   docker compose up -d
   ```
4. If the [changes](CHANGELOG.md) mention new collections, update the application's database rights: [MongoDB Atlas](mongodb-atlas-setup.md), `npm run db:role`.
5. If you have a public server, update it at the same time.

To go back, restore the backup into a new database and start the previous version.

## Updating from the five-type version

The update keeps every old pass, its number, history and QR code.

- Old material and asset passes become **Returnable** or **Non-Returnable** where the record makes that clear. The others appear under **Gate passes > Status > Old passes without an official type**, for an administrator to decide.
- Old vehicle passes have no meter readings. None are invented. Reports list them as incomplete.
- New rights are added to the standard roles. Rights you removed yourself stay removed. Custom roles may need a look.

## Monitor

- `https://<name>/api/v1/health/ready` returns 200 when the API and database work.
- **Settings > System health** shows more to administrators.
- `docker compose logs api` contains no passwords, codes or request contents.
