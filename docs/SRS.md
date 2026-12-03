# Requirements

The company has not yet confirmed the values listed in [Decisions needed](business-policy-decisions.md).

## Purpose

Replace paper gate passes. Someone requests a pass, the right people approve it, and security checks it at the gate. Every step is recorded.

The project presentation expects processing to fall from 5–10 minutes to under 2, errors to fall by 83%, and paper use by 90%. Nobody has measured these yet.

## Gate pass types

| Type | For | Must be given | Approval at first |
|---|---|---|---|
| **Employee** | Leaving during working hours | Reason, times, work or personal | Executive, then manager |
| **Vehicle** | Journeys of company and hired vehicles | Company or hired, registration number, driver, destination, purpose | Executive, then manager |
| **Returnable** | Items that must come back | Items and quantities, receiver, return date | Executive, manager, then General Manager |
| **Non-Returnable** | Items that leave for good | Items and quantities, receiver. No return date | Executive, manager, then General Manager |
| **Scrap Selling** | Scrap collected by a buyer | Category, weight or quantity, buyer | Executive, manager, then General Manager |
| **Shipment** | Finished goods to a customer or for export | Products, customer, local or export | Executive, manager, then General Manager |
| **Visitor** | Someone coming to meet an employee | Name, host, times | The host |
| **Temporary Guardroom** | An unplanned movement noted by security | Person, reason, direction | None: it only informs people |

Administrators can change approval steps, require more fields, and switch types off, without a developer.

## Rules

**Vehicles**
- The start meter reading is required when the vehicle leaves. The end reading is required to complete the journey.
- The server calculates the distance. A lower end reading, or a start reading below the vehicle's last one, is refused.
- A vehicle cannot be on two journeys at once.
- Corrections need a right and a reason. The original reading is kept.

**Goods**
- Returnable items can come back in parts. The pass stays open until everything is back, or an authorised person closes it with an explanation.
- Net weight is gross weight less empty weight. Scrap prices are hidden from people who do not need them, including gate officers.
- Goods on a vehicle still need their own approved pass.

**Temporary guardroom records**
- They never enter an approval list, and their QR code never allows anyone through.
- "I have read this" confirms reading, nothing else.

**At the gate**
- An officer can find a pass by QR code, employee number, vehicle number, pass number or visitor name. Finding a pass is not permission: the same checks apply to all five.
- The officer confirms identity, then records the real movement.
- Nothing is approved while the server or database is unavailable.

**Everyone**
- Nobody approves their own request.
- The General Manager gives the last approval for goods, scrap and shipments, and can name another manager to do it for a set time.
- HR and managers can limit how many employee passes each person gets in a week, month or year. Each department has its own limits.
- Approvers see the person's earlier passes before they decide.
- Anyone can ask for an account, but it works only after HR or an administrator approves it.
- There are seven roles: Super Admin, Admin/HR, General Manager, Manager, Executive, Security Officer and Employee.
- English and Sinhala everywhere, including messages and reports.
- History cannot be changed or deleted from the app.

## Quality targets

| Area | Target |
|---|---|
| Accessibility | WCAG 2.2 A and AA rules that can be checked automatically |
| Devices | Computer, tablet and phone, light and dark |
| Speed | QR check under 1 second with 200,000 past passes |
| Accuracy | Two people acting at the same moment produce one result |

## Not included

| Item | State |
|---|---|
| SMS and browser push | Not built |
| Automatic connection to an HR system | Not built. Employees can be imported from CSV or Excel |
| Barriers, RFID and other gate hardware | Not built. No code can open a gate |
| Scanning without a connection | Left out on purpose. See the [emergency procedure](emergency-gate-procedure.md) |
| Tamil | Not built |
