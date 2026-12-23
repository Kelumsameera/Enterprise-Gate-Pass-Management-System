# Automatic deployment to the factory server

> Rehearsed with a stand-in for Docker only. Not yet run on a real server.

1. You merge or push to `main`.
2. GitHub runs [CI](../.github/workflows/ci.yml): the tests, and a build of the containers.
3. The factory server asks GitHub every two minutes for the newest commit of `main` that passed everything.
4. It downloads that commit, builds it, starts it, and checks that it answers over HTTPS.
5. If a step fails, it starts the previous version again and does not repeat the failed commit.

Pushes to other branches never reach the server. The server only makes outgoing requests, so no port is opened and GitHub holds no password for it.

**Do not install a GitHub self-hosted runner on the server while the repository is public.** A stranger's pull request could run programs on it.

The people who can push to `main` decide what runs in the factory. In GitHub, protect `main`: require a pull request and the checks `test` and `containers`.

## Set up once, on a Windows server

You need Git and Docker Desktop with Linux containers. Docker Desktop must start at sign-in.

1. Download the project to a folder outside OneDrive:
   ```powershell
   git clone https://github.com/Kelumsameera/Enterprise-Gate-Pass-Management-System.git C:\gpms
   ```
2. Follow steps 1 to 3 of [Factory server](onpremise-deployment.md): `.env` and the certificate. Do not copy `.env` from a development computer. If IIS uses port 80, set `HTTP_PORT=8080`.
3. In PowerShell, in `C:\gpms`, make the first installation. It asks for the address of the database owner and does not save it:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\deploy\update.ps1 -Migrate
   ```
4. Create the first administrator and turn on backups: steps 5 and 6 of [Factory server](onpremise-deployment.md).
5. Turn on automatic deployment. Use PowerShell as administrator, signed in as the Windows user that runs Docker Desktop:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\deploy\update.ps1 -Install
   ```

Docker Desktop and this task run only while that Windows user is signed in. After a restart, sign in once; you may then lock the screen, but do not sign out.

## Daily use

The log is `.git\gpms-deploy.log` in the project folder.

| Log | Meaning |
|---|---|
| `DONE` | The new version runs |
| `WAITING` | The database must be updated first. Make a [backup](backup-restore.md), then run `update.ps1 -Migrate` |
| `FAILED`, then `RESTORED` | The previous version runs again. Correct the fault and push, or run `update.ps1 -Retry` |
| `ERROR` | GitHub or Docker could not be reached, or project files were changed on the server. It tries again by itself |

Users may notice a short interruption while the containers are replaced. Going back restores the program, not the database.

If the [changes](CHANGELOG.md) mention new collections, also update the application's database rights: [MongoDB Atlas](mongodb-atlas-setup.md), `npm run db:role`.

To stop automatic deployment, disable the task **GPMS automatic deployment** in Windows Task Scheduler and restart the server, or end the task's PowerShell process.

If the repository becomes private, the server needs its own read-only access to GitHub, and the script must be extended for that.
