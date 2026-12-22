# API server on Render

> Running since 3 December 2026 on Render's free plan, for trying out. The Vercel web app reaches it, and V2 runs there since 18 December 2026, with the company's employees in the production database. Signing in there has not been tested.
>
> That service was made by hand with `backend/Dockerfile` (root folder empty, Docker context `.`). `render.yaml` makes the same server with a paid plan and has not been used.

The web pages run on [Vercel](vercel-deployment.md) and the API runs on Render. `render.yaml` holds the settings.

## Set up

1. In Render, choose **New > Blueprint** and select this repository. Use a paid plan: the free plan sleeps after 15 minutes without visitors, and cannot send email by SMTP. [Microsoft 365 mail](microsoft-mail.md) uses HTTPS instead.
2. Render asks for two values:

   | Setting | Value |
   |---|---|
   | `APP_URL` | Address of the Vercel web app, such as `https://gatepass.example.com` |
   | `MONGODB_URI` | Address of the Atlas cluster, with the owner account for now |

3. In the Render service, open **Connect > Outbound** and add those addresses to **Network Access** in Atlas. Other Render customers share them, so the database password must be long and random. Never allow `0.0.0.0/0`.
4. Copy `APP_KEY` from **Environment** to the company's password vault. Without it, encrypted records cannot be read.
5. In **Shell**, which needs a paid plan, prepare the production database and make the first administrator:
   ```bash
   npm run migrate
   npm run admin:create -- <username> "<full name>"
   ```
   The second command prints a link. Open it within 24 hours to set the password.
6. Replace `MONGODB_URI` with the [restricted application account](mongodb-atlas-setup.md).
7. In Vercel, set `API_ORIGIN` to the Render address and `PROXY_SECRET` to the value Render made. Then deploy the web app again.

## Decide before use

- **Gate movements are refused on this server.** They belong to the factory server. If Render will be the only server, the company must decide whether officers may record movements over the internet. `ALLOW_GATE_MOVEMENTS=true` allows it.
- **Visitor addresses** come from the Vercel web app, together with `PROXY_SECRET`. Render changes how many proxies it adds, so `TRUST_PROXY` cannot find them.

New versions are not installed automatically. Use **Manual Deploy**.

Sources: [free plan](https://render.com/docs/free), [outbound addresses](https://render.com/docs/outbound-ip-addresses), [blueprints](https://render.com/docs/blueprint-spec)
