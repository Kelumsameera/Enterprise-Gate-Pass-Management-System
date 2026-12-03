# Changes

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
