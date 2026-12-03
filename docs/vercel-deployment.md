# Web app on Vercel

> A preview of the web app was built on Vercel on 3 December 2026. There is no public API server yet, so signing in there does not work and the pages show "The server is not available right now".

Only the web app runs on Vercel. The API needs a process that keeps running, for live updates, reminders and email, so it goes on a normal server. [Why and how they fit together](hybrid-deployment.md)

## Set up

1. Get company permission to make the system reachable from the internet, and check that your Vercel plan allows company use.
2. Start the public API server first.
3. In Vercel, import the repository and set:

   | Setting | Value |
   |---|---|
   | Root Directory | `frontend` |
   | Include files outside the Root Directory | On, because the app uses `shared` and `docs` |
   | Framework | Next.js, with its usual build command |
   | `API_ORIGIN` | Address of the public API, such as `https://api.gatepass.example.com` |
   | `PROXY_SECRET` | The same value as on the API server |

4. Deploy. After changing either variable, deploy again.
5. Put the Vercel address first in `APP_URL` on both API servers.

Never enter `MONGODB_URI` or `APP_KEY` in Vercel. The web app does not need them. Do not set `NODE_ENV` either: Vercel does that.

`frontend/vercel.json` sets the install command. Without it, Vercel installs only the packages of `frontend`, and the build stops because TypeScript is in the main folder.

Vercel's free Hobby plan is for personal, non-commercial use. Company use needs a paid plan.

## Limits to test

| Limit | Effect |
|---|---|
| Requests to another server may take up to 120 seconds | The live connection reconnects by itself. Very large reports may need a shorter period |
| Functions accept 4.5 MB | Requests to the API are passed on rather than handled by a function, so 5 MB uploads should work. Test one |

Sources: [rewrites](https://vercel.com/docs/routing/rewrites), [limits](https://vercel.com/docs/limits), [functions](https://vercel.com/docs/functions/limitations), [monorepos](https://vercel.com/docs/monorepos/monorepo-faq)
