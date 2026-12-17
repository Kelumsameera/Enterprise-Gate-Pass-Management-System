# Changes

## V2 (branch `v2-upgrade`, not released)

**Fixed**
- Live monitor figures are counted by the database for every active pass. Before, they were counted from the first 500
  only, so with more passes the overdue and "outside" numbers were too low. The list now has pages, search and
  department, type, vehicle-ownership and side filters.
- A security officer can no longer verify or record their own movement, or a guardroom record about themselves.

**Security**
- Administrators must use multi-factor sign-in in production and cannot turn it off.
- Optional virus scanning of uploads with a ClamAV server (`CLAMAV_URL`). Uploads are refused while the scanner is down.

**Gate screen**
- A countdown shows how long a verification can still be confirmed, using the server's clock. At zero the button
  changes to "Scan again". The screen goes from Verified to Confirmation Required to Recorded, and Recorded appears only
  after the server has saved the movement.

**Phones**
- Employees get a bottom bar: Home, My Passes, New Pass, Notifications (with unread count) and Profile.

**API**
- `GET /gate/monitor` adds `counts` and `meta` and accepts filters and pages. `active` is now one page (50 by default).
- `POST /gate/verify` adds `serverTime` and `seconds`.

## Eight-type upgrade, December 2026

**New**
- Eight gate pass types. Material and asset passes became Returnable and Non-Returnable.
- Company and hired vehicles, with meter readings, calculated distance, corrections and mileage reports.
- Scrap sales with weights and values, and shipments with export details.
- Temporary guardroom records that inform people without asking for approval.
- Finding a pass at the gate by employee, vehicle or pass number.
- My Profile with photo, and one Settings page for everything.
- Sinhala.
- MongoDB instead of PostgreSQL, with a copy command. The old database is not changed.
- A factory and a public server can share one database.
- General Manager role, with the final approval of goods, scrap and shipments.
- Limits on employee passes a week, month or year, for each department.
- Approvers see a person's earlier passes before they decide.
- Select a person and give them roles and extra permissions.
- People can ask for an account. HR or an administrator approves it.
- [Sign in with Google](google-sign-in.md), off until it is set up.
- A user guide with pictures, in English and Sinhala. Also in the app's menu.
- New sign-in page.
- Encrypted backups, and data retention that is off until approved.

**Changed**
- Pass numbers start with their type, such as `VEH-2026-000001`. Old numbers stay.
- Notifications count as read when they are on the screen. "Clear all" empties the list; the records stay for reports.
- New icons and messages. The system's name is above the company's.
- Long lists show "10,000+" instead of an exact total, which makes them much faster.

**Fixed**
- Permissions overlapped in the role window, and the dashboard had empty space below it.
- A guardroom record could be given an approval workflow.
- An officer could complete a vehicle journey from the public server.
- The audit log kept visitors' ID numbers in plain text.
- Some notifications showed internal names such as "scrap_selling".

New database collection: `account_requests`. Update the application's database rights.

To update, see [Deployment](deployment.md#update).

## First version

Five pass types, English, PostgreSQL.
