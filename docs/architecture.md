# Architecture

```mermaid
flowchart LR
  F[Factory browser] -- HTTPS --> N[nginx]
  N --> W1[Web app]
  N -- /api --> A1[API, factory server]
  P[Public browser] -- HTTPS --> W2[Web app on Vercel]
  W2 -- /api --> A2[API, public server]
  A1 --> M[(One MongoDB Atlas database)]
  A2 --> M
```

One database, two ways in. Only the factory server records gate movements. The public part is optional and has not been deployed.

The API makes every decision. The web app holds no business rules, so a hidden button is never what protects an action.

## Where things are

| Path | Contents |
|---|---|
| `shared/domain.ts` | Pass types, statuses and allowed status changes |
| `shared/fields.ts` | The fields of each pass type. Forms, checks, details and PDFs are all made from it |
| `shared/si.json` | Sinhala texts |
| `backend/src/middleware/route.ts` | Declares every endpoint and applies sign-in, CSRF, permission and input checks |
| `backend/src/workflows` | Life of a pass, approvals, gate movements, vehicle journeys |
| `backend/src/modules` | Accounts, organisation, passes, files, settings, reports |
| `backend/src/jobs` | Notifications, email, reminders, expiry, audit sealing |
| `backend/src/database` | Structure, updates, import, backup, checks |
| `frontend/src/components` | The app's own UI parts |
| `frontend/src/features` | One file per area of the app |

## Life of a pass

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Pending: submit
  Pending --> Pending: next approval
  Pending --> Draft: sent back to correct
  Pending --> Rejected
  Pending --> Issued: last approval, QR created
  Issued --> Active: first movement, return expected
  Issued --> Completed: first movement, no return
  Issued --> Expired: not used in time
  Active --> Completed: returned
  Issued --> Revoked
  Active --> Revoked
```

Requests and unused passes can also be cancelled. A temporary guardroom record starts as **Recorded** and is never approved.

## Decisions worth knowing

- **Two steps at the gate.** Verifying records nothing. The officer then confirms the real movement within 120 seconds. A repeated confirmation returns the first result.
- **All five ways to find a pass end in the same check.** Lookup only finds; it cannot authorise.
- **Approval steps are copied when a request is submitted.** Changing a workflow never alters requests in progress.
- **Transactions guard each pass.** If two servers change one pass, the second starts again with the new state.
- **Notifications go through the database.** A crash can delay a message but not lose it, and several servers send it once.
- **Live updates carry only a topic name.** The browser then asks for data it may see.
- **Long lists count up to 10,000.** An exact total would cost far more than the page itself.

## Dependencies

| Package | Why |
|---|---|
| express | HTTP server required by the brief |
| mongodb | Official database driver, without an ORM |
| zod | Checks every request and generates the API description |
| qrcode, jsqr | Draw QR codes; read them from the camera |
| react-icons | All icons, from its Tabler set. Only the icons in use are sent to the browser |
| react-hot-toast | Short messages after an action |
| pdfkit | PDF passes and reports |
| nodemailer | Sends email through the company's mail server |
| next, react, react-dom | Web application required by the brief |
| pg | Only reads the original PostgreSQL database during the import |
| *Development only:* typescript, eslint, Playwright, axe-core, pngjs | Checks and tests |

The eight-type upgrade added two runtime packages, react-icons and react-hot-toast, at the owner's request. There is no ORM, UI kit, CSS framework, chart library or state library.
