<p align="center"><img src="backend/assets/logo.png" alt="Flexicare logo" width="84"></p>

<h1 align="center">Enterprise Gate Pass Management System</h1>

<p align="center"><strong>Secure. Smart. Seamless.</strong><br>
Ask for a gate pass, get it approved, and show it at the gate.</p>

![The sign-in page](docs/screenshots/authentication/desktop-login.webp)

Digital gate passes for Flexicare Lanka (Pvt) Ltd, in English and Sinhala. The system replaces paper slips for people, vehicles, goods and visitors, and keeps a permanent record of who approved what and who passed the gate.

> **Status:** built and tested on a development computer. Not deployed, and [not ready for production](docs/production-readiness.md).

**Go to:** [Start it](#start-it-on-your-computer) · [Test accounts](#development-test-accounts) · [User guide](docs/user-guide.md) · [භාවිත මාර්ගෝපදේශය](docs/user-guide.si.md) · [All screenshots](docs/screenshots/README.md) · [Architecture](docs/architecture.md) · [Deployment](docs/deployment.md)

## What it looks like

| Employee dashboard | Choosing a gate pass |
|---|---|
| ![Employee dashboard](docs/screenshots/dashboards/employee-dashboard.webp) | ![Choosing a gate pass](docs/screenshots/gate-passes/gate-pass-selection.webp) |
| **Approvals** | **Checking a pass at the gate** |
| ![Requests waiting for approval](docs/screenshots/approvals/pending-approvals.webp) | ![A pass found by its number](docs/screenshots/guardroom/pass-reference.webp) |
| **Vehicle distance** | **Administrator dashboard** |
| ![Meter readings and distance](docs/screenshots/gate-passes/vehicle-total-distance.webp) | ![Administrator dashboard](docs/screenshots/dashboards/super-admin-dashboard.webp) |
| **Settings** | **My Profile** |
| ![Settings](docs/screenshots/settings/gate-pass-types.webp) | ![My Profile](docs/screenshots/profiles/my-profile.webp) |
| **English** | **සිංහල** |
| ![A form in English](docs/screenshots/gate-passes/company-vehicle-form.webp) | ![The same form in Sinhala](docs/screenshots/localization/sinhala-gate-pass-form.webp) |

<p align="center">
<img src="docs/screenshots/authentication/mobile-login.webp" alt="Sign-in on a phone" width="23%">
<img src="docs/screenshots/mobile/employee-dashboard.webp" alt="Dashboard on a phone" width="23%">
<img src="docs/screenshots/mobile/qr-gate-pass.webp" alt="Gate pass with its QR code on a phone" width="23%">
<img src="docs/screenshots/mobile/security-verification.webp" alt="Checking a pass on a phone" width="23%">
</p>

The pictures come from the real application, with made-up people and passes.

## What it does

### Eight types of gate pass

| Type | For | Approved by |
|---|---|---|
| Employee | Leaving during working hours | Executive, then manager |
| Vehicle | Journeys of company and hired vehicles | Executive, then manager |
| Returnable | Items that must come back, also in parts | Executive, manager, General Manager |
| Non-Returnable | Items that leave for good | Executive, manager, General Manager |
| Scrap Selling | Scrap collected by a buyer, with weights and value | Executive, manager, General Manager |
| Shipment | Finished goods for customers or export | Executive, manager, General Manager |
| Visitor | People who come to meet someone | The person they meet |
| Temporary Guardroom | Writing down something unplanned | **Nobody.** It only informs people |

These steps can be changed under **Workflows**, also for one department. Nobody can approve their own request.

A **Temporary Guardroom** record is made by a security officer. Managers, HR and others are told about it. Confirming "I have read this" is not approval, and the record gives no permission to pass.

### Vehicles and distance

The officer enters the odometer when the vehicle leaves and when it returns. The server calculates the distance and refuses a missing or lower reading. Hired vehicles may also make one-way journeys. Reports add up distance by vehicle, driver and department.

### At the gate

An officer can find a pass by **QR code, employee number, vehicle number, pass number** or visitor name. All of them end in the same check: approval, time, gate, direction and earlier movements. A number only finds a pass. It never gives permission, and without a QR code the officer must first confirm the person's identity.

### Who uses it

| Role | Can |
|---|---|
| Employee | Ask for passes and show them |
| Executive, Manager | Approve, and see a person's earlier passes first |
| General Manager | Give the final approval for goods, or name someone to do it |
| Security Officer | Check passes, record movements, write guardroom records |
| Admin / HR | Employees, departments, new accounts and pass limits |
| Super Admin | Users, roles, workflows, settings and the audit log |

### Also included

Account requests approved by HR, optional Google sign-in, profiles with photo, notifications, live gate monitor, incidents, Excel, PDF and CSV reports, dark mode, phone and tablet layouts, and a user guide inside the app.

## How it is built

```mermaid
flowchart LR
  F[Factory browsers] --> W1[Web app] --> A1[API on the factory server]
  P[Browsers outside] -.-> W2[Web app on Vercel] -.-> A2[Public API server]
  A1 --> M[(MongoDB: GatePassesManagementSystem)]
  A2 -.-> M
```

The dotted part is optional and **has not been deployed**. Both servers would share one database, so the factory needs an internet connection. Only the factory server records gate movements.

| Part | Made with |
|---|---|
| Web app | Next.js 16, React 19, TypeScript, own UI components |
| API | Node.js 24, Express 5, Zod |
| Database | MongoDB 8 with the official driver |
| Tests | Node test runner, Playwright, axe |

```text
frontend/        web app and browser tests
backend/         API, database updates, test accounts and API tests
shared/          pass types, form fields and Sinhala texts, used by both
docs/            guides, manuals and screenshots
infrastructure/  nginx
scripts/         local database, checks and generated documents
```

## Start it on your computer

You need [Node.js 24](https://nodejs.org), Git, and MongoDB 8. Either use a MongoDB Atlas cluster, or install MongoDB on your computer.

**1. Get the code**

```bash
git clone https://github.com/Kelumsameera/enterprise-gate-pass-management-system.git
cd enterprise-gate-pass-management-system
npm ci
```

**2. Make your settings file**

```bash
cp .env.example .env        # Linux and macOS
Copy-Item .env.example .env # Windows PowerShell
```

Fill in two values in `.env`. Never commit this file.

| Value | Where it comes from |
|---|---|
| `MONGODB_URI` | Your [Atlas cluster](docs/mongodb-atlas-setup.md), or `npm run db:dev`, which starts a private MongoDB and prints its address |
| `APP_KEY` | `node -e "console.log(crypto.randomBytes(32).toString('base64'))"` |

**3. Prepare an empty development database**

```bash
npm run migrate    # creates or updates the database, never deletes records
npm run seed:dev   # test accounts; refuses a production database or one with users
```

**4. Start both parts, each in its own terminal**

```bash
npm run dev:api    # http://localhost:4000/api/v1/health/ready shows "ok"
npm run dev:web    # open http://localhost:3000
```

## Development test accounts

> **For development only. Never use these accounts or this password in production.**

The password for all of them is `DevPassword#2026`.

| Username | Role | Employee no. | Department |
|---|---|---|---|
| `admin` | Super Admin | | |
| `hr` | Admin / HR | E1001 | Human Resources |
| `manager` | Manager | E1002 | Production |
| `executive` | Executive | E1003 | Production |
| `security` | Security Officer | E1004 | Security |
| `employee` | Employee | E1005 | Production |
| `manager2` | Manager | E1006 | Management |
| `executive2` | Executive | E1007 | Management |
| `security2` | Security Officer | E1008 | Security |
| `employee2` | Employee | E1009 | Warehouse |
| `gm` | General Manager | E1010 | Management |

**Try a complete gate pass**

1. As `employee`: **New gate pass > Employee Gate Pass**, fill it in and submit.
2. As `executive`, then as `manager`: **Approvals > Approve**.
3. As `employee`: open the pass. Its QR code is now shown.
4. As `security`: **Scan and verify**, choose Main Gate and **Employee Number**, enter `E1005`, verify, then record the exit.

## Commands

| Command | What it does |
|---|---|
| `npm run typecheck`, `npm run lint`, `npm run i18n:check` | Static checks, and a search for text without Sinhala |
| `npm test` | Tests of the API, on a real database |
| `npm run test:e2e` | Browser tests. First run `npx playwright install` |
| `npm run build` | Production build of the web app |
| `npm run db:check`, `npm run users:check` | Show the state of the database and the accounts. They change nothing |
| `npm run admin:create -- <username> "<full name>"` | Creates an administrator and prints a one-time link for the password |
| `npm run db:backup`, `npm run db:restore` | [Backup and restore](docs/backup-restore.md) |
| `npm run docs`, `npm run pictures` | Make the API and database references, and the screenshots, again |

`npm test`, `npm run test:e2e` and `npm run pictures` **erase the test database** each time. They refuse any server that is not on this computer, so start `npm run db:dev` first.

## If something does not work

| Problem | Try |
|---|---|
| The API does not start | Read its first error. Usually `MONGODB_URI` or `APP_KEY` is missing in `.env` |
| The database cannot be reached | With Atlas, allow your IP address under **Network Access**. Then run `npm run db:check` |
| Port 3000 or 4000 is in use | Close the other program that uses it |
| A test account cannot sign in | Run `npm run users:check`. Five wrong passwords lock an account for a while |

More in [troubleshooting](docs/troubleshooting.md).

## Security

- The API checks every permission. A hidden button is never the protection.
- Passwords are hashed, sensitive fields are encrypted, and a changed audit log can be detected.
- Multi-factor sign-in, account lockout, CSRF protection and rate limits are built in.
- There has been **no independent security test**. See [security](docs/security.md) and the [developer's review](docs/security-review.md).

## Known limits

- The online copy on Vercel and Render is for trying out. It has no accounts yet.
- Docker, HTTPS on a company server, real email, real Google sign-in and gate devices have not been tested.
- The company has not yet answered [the open questions](docs/business-policy-decisions.md).
- The Sinhala text has not been checked by a native reviewer.
- Without a database connection, no pass can be checked. The gate then uses the [emergency procedure](docs/emergency-gate-procedure.md).

## Documentation

| For | Read |
|---|---|
| Everyone | User guide in [English](docs/user-guide.md) and [Sinhala](docs/user-guide.si.md). Also inside the app, under **Documentation** |
| Each role | [Employee](docs/manuals/employee.md), [manager and executive](docs/manuals/approver.md), [security officer](docs/manuals/security-officer.md), [administrator and HR](docs/manuals/administrator.md). Each has a Sinhala version |
| Management | [Requirements](docs/SRS.md), [decisions needed](docs/business-policy-decisions.md), [production readiness](docs/production-readiness.md), [implementation report](docs/implementation-report.md) |
| IT operations | [Factory server](docs/onpremise-deployment.md), [automatic deployment](docs/automatic-deployment.md), [local database](docs/local-database.md), [Vercel](docs/vercel-deployment.md), [Render](docs/render-deployment.md), [Google sign-in](docs/google-sign-in.md), [Microsoft 365 mail](docs/microsoft-mail.md), [Windows and Android apps](docs/apps.md), [backup](docs/backup-restore.md), [data retention](docs/data-retention.md) |
| Developers | [Architecture](docs/architecture.md), [database](docs/database.md), [API](docs/api.md), [languages](docs/localization.md), [changes](docs/CHANGELOG.md) |

Company software of Flexicare Lanka (Pvt) Ltd. Keep this repository private.
