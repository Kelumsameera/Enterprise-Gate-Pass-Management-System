# Gate Pass Management System

Digital gate passes for Flexicare Lanka (Pvt) Ltd, in English and Sinhala: request, approve, check at the gate, and keep a permanent record.

**Status:** tested on a development computer. Not yet deployed, and [not ready for production](docs/production-readiness.md).

## Start it on a development computer

You need Node.js 24 and a MongoDB Atlas cluster, or a local MongoDB 8.

```bash
npm install
cp .env.example .env     # only if you have no .env; then fill in MONGODB_URI and APP_KEY
npm run migrate          # creates or updates the database, never deletes records
npm run seed:dev         # eleven test accounts, only into an empty development database
npm run dev:api          # terminal 1: http://localhost:4000/api/v1
npm run dev:web          # terminal 2: open http://localhost:3000
```

To work without Atlas, run `npm run db:dev`. It starts a private MongoDB on this computer and prints the address for `MONGODB_URI`. To prepare Atlas, see [MongoDB Atlas](docs/mongodb-atlas-setup.md).

## Development Test Accounts

> **These are development-only demonstration credentials. Never use these accounts or passwords in production.**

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

### Try a complete gate pass

1. As `employee`: **New gate pass > Employee Gate Pass**, fill it in and submit.
2. As `executive`, then as `manager`: **Approvals > Approve**.
3. As `employee`: open the pass. Its QR code is now shown.
4. As `security`: **Scan and verify**, choose Main Gate, choose **Employee Number**, enter `E1005`, verify, then record the exit and later the return.

Switch language with **EN / සිං** at the top of every page. On a phone it is in the account menu.

## Gate pass types

Employee, Vehicle, Returnable, Non-Returnable, Scrap Selling, Shipment, Visitor, and Temporary Guardroom. The last one only informs people; it is never approved. [What each type needs](docs/SRS.md#gate-pass-types)

## Commands

| Command | What it does |
|---|---|
| `npm run typecheck`, `npm run lint`, `npm run i18n:check` | Static checks, and a search for text without Sinhala |
| `npm test` | Tests of the API, on a real database |
| `npm run test:e2e` | Browser tests |
| `npm run build` | Production build of the web app |
| `npm run db:check`, `npm run users:check` | Show the state of the database and the accounts. They change nothing |
| `npm run admin:create -- <username> "<full name>"` | Creates an administrator and prints a one-time link for the password |
| `npm run db:backup`, `npm run db:restore` | [Backup and restore](docs/backup-restore.md) |
| `npm run docs` | Rewrites the API and database references |

`npm test` and `npm run test:e2e` erase the test database each time. They refuse any server that is not on this computer, so start `npm run db:dev` first.

## Documentation

| For | Read |
|---|---|
| Everyone | [How to use the system](docs/user-guide.md), [සිංහල](docs/user-guide.si.md) |
| Users | [Employee](docs/manuals/employee.md), [manager and executive](docs/manuals/approver.md), [security officer](docs/manuals/security-officer.md), [administrator and HR](docs/manuals/administrator.md). Each has a Sinhala version |
| Management | [Requirements](docs/SRS.md), [decisions needed](docs/business-policy-decisions.md), [production readiness](docs/production-readiness.md), [implementation report](docs/implementation-report.md) |
| IT operations | [Deployment](docs/deployment.md), [Google sign-in](docs/google-sign-in.md), [backup](docs/backup-restore.md), [troubleshooting](docs/troubleshooting.md), [security](docs/security.md), [data retention](docs/data-retention.md) |
| Developers | [Architecture](docs/architecture.md), [database](docs/database.md), [API](docs/api.md), [languages](docs/localization.md), [changes](docs/CHANGELOG.md) |
| Gate staff | [When the system is down](docs/emergency-gate-procedure.md) |
