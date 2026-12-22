# Troubleshooting

| Problem | What to do |
|---|---|
| "Invalid environment configuration" at start | The message names the setting. Correct it in `.env` |
| "APP_URL must use https in production" | Set the full `https://` address |
| "Request origin is not allowed" | The address in the browser must match `APP_URL`. Several addresses can be listed, separated by commas |
| Signed out immediately after signing in | The site must be opened over HTTPS; check the certificate |
| Account locked | Wait 15 minutes, or have an administrator create a **Password link** |
| Lost authenticator phone | Administrator: **Password link**, tick "Also turn off multi-factor sign-in" |
| Camera does not start | Allow the camera in the browser. It works only over HTTPS. A handheld scanner or another way of finding the pass also works |
| "No approver is available for ..." when submitting | Set an executive and manager for the department or its parent, and check both have active accounts with the right role |
| Pass refused at the gate | The message gives the reason: too early, expired, wrong gate, already used, or replaced code |
| Pages do not update by themselves | The proxy must not buffer `/api/v1/events`; compare with `infrastructure/nginx/gpms.conf.template` |
| Emails are not sent | Set `MAIL_FROM` and `SMTP_URL` on the server, or use [Microsoft 365 mail](microsoft-mail.md). An administrator can then send a test email. Without them, deliveries are recorded as not configured |
| A new gate pass type is missing, or `db:check` reports missing collections | Run `npm run migrate` with the owner account |
| "This server does not record gate movements" | You are on the public server. Use the factory address |
| "Meter reading is lower than the last recorded reading" or similar | Read the odometer again. If it was replaced, an authorised person records that on the pass or under **Vehicles** |
| A vehicle is "still on another journey" | Complete that journey first. If the vehicle will not come back, use **Complete journey** on its pass |
| Guardroom records cannot have movements | An administrator must name the approved procedure in **Settings > Gates and guardroom** |
| "Changed by someone else" when saving settings | Reload the page and try again |
| "The system is busy or the database is unavailable" | Check the internet connection and the Atlas address list, then run `npm run db:check` |
| Any other error | Note the request ID and search for it in `docker compose logs api` |
| Development: files locked or slow installs | Keep the project outside OneDrive or other synced folders |
