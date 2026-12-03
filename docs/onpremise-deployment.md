# Factory server

> Not yet run: Docker was not available during development.

## You need

- A Linux server with Docker Engine and Compose, 2 CPUs and 4 GB memory
- Internet access from the server to MongoDB Atlas
- An internal DNS name such as `gpms.example.lan`, and a TLS certificate that company devices trust
- [The database and its accounts](mongodb-atlas-setup.md)

## Install

1. Copy the project to the server and make the settings file:
   ```bash
   cp .env.onpremise.example .env && chmod 600 .env
   ```
2. Fill in `.env`. Each line explains itself. Put a copy of `APP_KEY` in the company password vault: without it, encrypted data and QR codes are lost.
3. Put the certificate in `infrastructure/nginx/certs` as `fullchain.pem` and `privkey.pem`.
4. Build, and prepare the database with the owner account. Its address is not saved on the server:
   ```bash
   docker compose build
   MONGODB_OWNER_URI='<owner address>' docker compose run --rm tools backend/src/database/migrate.ts
   docker compose up -d
   ```
5. Create the first administrator. The command prints a link for setting the password:
   ```bash
   docker compose exec api node backend/src/database/create-admin.ts <username> "<full name>"
   ```
6. Turn on daily backups:
   ```bash
   docker compose --profile backup up -d
   ```
7. Run `bash scripts/verify-deployment.sh`, then complete the [checks after installation](deployment-verification.md).
8. Follow "First set-up" in the [administrator guide](manuals/administrator.md).

Never run the test accounts command here. It refuses to run in production.

**With Coolify** or another host that has its own HTTPS proxy, use `docker-compose.coolify.yml`. Give the public address to the `web` service, port 3000.

**If the internet connection fails,** the database cannot be reached and the gate must use the [emergency procedure](emergency-gate-procedure.md). Consider a second connection.
