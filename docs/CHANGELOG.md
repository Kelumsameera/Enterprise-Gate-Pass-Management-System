# Changes

## V2 (branch `v2-upgrade`, not released)

**Apps**
- "Get the app" on the sign-in page: a Windows setup file, an Android app, and installation from the browser for iPhone,
  Mac and others. See [apps](apps.md).
- Installation on a Linux server without Docker, with automatic deployment and a trusted certificate:
  `scripts/deploy/linux`.

**Fixed**
- Live monitor figures are counted by the database for every active pass. Before, they were counted from the first 500
  only, so with more passes the overdue and "outside" numbers were too low. The list now has pages, search and
  department, type, vehicle-ownership and side filters.
- A security officer can no longer verify or record their own movement, or a guardroom record about themselves.

**Speed**
- A click on the menu changes the page at once. Lists you opened before are shown immediately and refreshed, and the
  dashboard is requested while the app is still starting. Kept lists live in memory only and are emptied at sign-out.

**Security**
- Administrators must use multi-factor sign-in in production and cannot turn it off.
- Optional virus scanning of uploads with a ClamAV server (`CLAMAV_URL`). Uploads are refused while the scanner is down.
- With a scanner, files stored earlier are scanned too. An infected file is put in quarantine: nobody can open it, an
  incident is opened, and an administrator can delete it.
- `npm run key:rotate` moves everything encrypted or sealed to a new `APP_KEY`. See [Security](security.md#changing-app_key).

**Email**
- Email can be sent through Microsoft 365 with OAuth instead of a mailbox password. See [Microsoft 365 mail](microsoft-mail.md).

**Look and phones**
- New look on every page, in light and dark: rounded buttons and panels, soft shadows, calmer colours, one type scale and
  small movements that stop when the device asks for less motion. All functions are where they were. The pictures in the
  documentation still show the earlier look; `npm run pictures` takes them again.
- Every page, window and menu fits phones from 320 px, lying phones and tablets, in English and Sinhala. Buttons are large
  enough for a finger, fields do not make an iPhone zoom in, and the buttons that send a request or record a movement stay
  within reach of the thumb. The `phone layout` tests check this.
- The menu, the top bar and the phone's bottom bar float above the page as glass. What people read and fill in stays on solid
  surfaces. Where the browser cannot blur, or the device asks for less transparency, the glass is nearly solid.
- Every status has a picture as well as a colour and a word. An open employee pass says **Checked out** and an open visitor
  pass says **Checked in**.
- While a page loads, its outline is shown in grey. The scan field is larger on wide screens, and the camera picture shows
  where to hold the code. The menu carries a small SmartInnovate mark.
- Sign-in, registration and the password pages keep their picture, curved sheet and coloured corner.

**Calendar**
- A calendar in the menu shows how many gate passes are expected each day and of which type, with overdue ones in red. A day
  opens its passes. Everyone sees only the passes they may see elsewhere. It can be limited to one type or to your own.

**Gate screen**
- A countdown shows how long a verification can still be confirmed, using the server's clock. At zero the button
  changes to "Scan again". The screen goes from Verified to Confirmation Required to Recorded, and Recorded appears only
  after the server has saved the movement.

**Requests**
- **Duplicate as draft** copies one of your passes into a new draft that starts soon and lasts as long as the original.
  Everything is checked again, as for a new request.
- **Who will approve** shows each step and the people who decide it before a request is submitted. If a step has nobody,
  the form says so at once. The preview and Submit use the same rules.
- Saving the same new request twice (double tap, lost answer) makes one draft. If the answer to Submit is lost, the
  form checks the pass instead of showing an error. The form warns before you leave it with unsaved answers.

- Answers are saved by themselves while you fill in a request, also when you correct a draft. If the page closes, the form
  and the dashboard offer to continue. Unfinished copies are encrypted and deleted after 30 days.
- Requests you make often can be saved as your own **templates**, up to 20.

- **Workflow for one employee.** Choose it on the employee record or while approving a new account. It decides who approves
  that person's employee gate passes. Administrators make these under Workflows; two are ready: executive only, manager only.
- **Time outside.** A pass shows when the person really left, how long they have been out until now, and the total after they
  return. It counts from the recorded exit, not the planned time. Also in the pass list, the live monitor, the gate screen
  and the new report **Employee time outside**.
- Approving a new account copies the phone number and email to the employee record where it has none. `npm run migrate`
  does the same for accounts approved earlier, and is needed before this version is used.

**Dashboard and reports**
- **What to do next** on the dashboard lists late returns, requests sent back, drafts and other things only you can do.
- Report filters can be saved under a name. New reports: **Approval turnaround** and **Incidents**.

**Approvals**
- The inbox shows how long is left to decide each request and puts the most urgent first. It can be searched, sorted and
  filtered by late, passed on to me, type and department.
- **Review** opens everything about a request beside the list.
- **Send back** asks the requester to correct a request instead of rejecting it. The request keeps its number, documents,
  history and earlier decisions. After it is submitted again, every level decides again.
- A late request is now passed on only to people in the chosen role who may approve.

**Gate screen (kiosk)**
- **Full screen** for gate PCs and tablets, and a **Connected / No connection** sign. With no connection the screen
  says not to let anyone pass and to follow the emergency procedure.
- Verify and lookup limits are counted in the database, so they hold across all servers.

**Notifications and administration**
- Notifications have categories (requests and approvals, returns, gate, security), an unread filter and search.
- **Messages on this device**: short messages on a phone or computer while the app is closed, turned on by each person in My
  Profile. Only the title is sent. Off until the server has VAPID keys (`npm run push:keys`).
- Settings can be exported to a file without secrets and imported on another server, with a reason. Every change is
  listed with who made it and why.
- System health shows the last checked backup and the result of the daily audit chain check.

**Phones**
- Employees get a bottom bar: Home, My Passes, New Pass, Notifications (with unread count) and Profile.

**API**
- `GET /gate/monitor` adds `counts` and `meta` and accepts filters and pages. `active` is now one page (50 by default).
- `POST /gate/verify` adds `serverTime` and `seconds`.
- `POST /approvals/:id/decision` accepts `SEND_BACK` with a comment. `GET /approvals` accepts `type`, `departmentId`, `show`
  and `sort`, searches with `q`, and adds `dueAt`, `escalatedAt`, `round` and the `meta` counts. Its order is now by time left; `sort=starts`
  gives the order used before. Passes add `sentBack`, and approval steps add `round`, `dueAt` and `escalatedAt`.
- New: `POST /passes/:id/duplicate`, `GET /settings/export`, `POST /settings/import`, `GET /settings/history`.
  `POST /passes` accepts `clientKey`; `GET /notifications` accepts `category`, `unread` and `q`; `GET /health` adds
  `lastBackupAt`, `backupLate`, `auditCheck`, `virusScanner`.
- New: `GET /saved`, `PUT /saved/unfinished`, `POST /saved`, `DELETE /saved/:id`, `GET` and `POST /push`, `POST /push/here`,
  `POST /push/off`, `GET /quarantine`, `DELETE /quarantine/:id`, `GET /approval-route`. `GET /dashboard` adds `next`.
- New optional settings on the server: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `CLAMAV_URL`.
- New collections `system_status`, `saved_items` and `push_devices`. On deploy run `npm run db:init`, then update the Atlas role `gpmsApplication` with the privileges `npm run db:role` prints.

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
