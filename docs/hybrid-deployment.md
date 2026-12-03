# Factory and public together

> Tested only as several servers on one computer. It has not been deployed.

| | Factory | Public |
|---|---|---|
| Address | Internal name | Public name |
| Web app | Docker | [Vercel](vercel-deployment.md) |
| API | Docker | Any host that keeps a Docker or Node.js process running |
| `DEPLOYMENT_MODE` | `local` | `cloud` |
| Request, approve, follow passes | Yes | Yes |
| Record movements at the gate | Yes | **No.** The server refuses |

Both use the same Atlas database and the same `APP_KEY`, so there is nothing to synchronise. A pass approved at home can be used at the gate at once.

## Set up the public API

1. Install the [factory server](onpremise-deployment.md) first.
2. Build `backend/Dockerfile` from the project folder on the host.
3. Enter the values from `.env.cloud.example` as the host's secret settings.
4. Allow the host's fixed address in Atlas. Do not open Atlas to every address.
5. Deploy the web app, then run the [two-server test](hybrid-testing.md).

`PROXY_SECRET` makes the API answer only requests that come through the web app. The factory server is never reachable from the internet.

## If something stops

| What stops | Still works |
|---|---|
| Public server | Everything in the factory |
| Factory server | Requests and approvals. The gate uses the [emergency procedure](emergency-gate-procedure.md) |
| Atlas, or the factory's internet connection | Nothing is approved or recorded. The gate uses the emergency procedure |
