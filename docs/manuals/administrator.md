# Administrator and HR guide

[සිංහල](administrator.si.md)

New here? Start with [how to use the system](../user-guide.md).

For Super Admin and Admin/HR. You see only the menus your role allows.

## First set-up

1. **Departments:** add each one. Set "Reports to" so approvers can be inherited.
2. **Employees:** choose **Import** and load a CSV or Excel file with the columns `employee_no, full_name, department_code, designation, email, phone`. If any row is wrong, nothing is imported and the rows are listed.
3. **Departments** again: set the executive and manager of each.
4. **Users and roles:** choose **Add user**, link the employee and choose roles. Give the one-time link to that person privately.
5. **Gates:** add each gate and its officers. Officers work only at their own gates.
6. **Workflows:** check the approval steps and reasons.
7. **Settings:** go through each section with the [decisions needed](../business-policy-decisions.md).
8. Make one test pass from request to return.

## Settings

Search, or choose a section. Changes take effect after **Save changes**, and the audit log keeps your reason.

| Section | For example |
|---|---|
| Organisation | Company name, logo, colour |
| Gate pass types | Turn a type off; its number prefix; extra required fields |
| Approvals and reasons | How early a pass works; longest time for returnable items |
| Vehicles and goods | Vehicle types, units, whether an odometer photo is required |
| Gates and guardroom | Who is told about guardroom records, and the approved procedure |
| Sign-in and security | Session length; multi-factor sign-in for administrators |
| Language and reports | Usual language; Sinhala for your job titles |

Database, email and encryption settings are on the server, not here.

## Everyday tasks

| Task | Where |
|---|---|
| Approve someone who asked for an account | **New accounts > Approve**. Ask the person for their request number first. HR gives the Employee role; an administrator can choose others |
| Give one person a role or an extra permission | **Users and roles > Give permissions**, then select the person |
| Limit how many passes a person may take | **Gate pass limits**, then **Change** next to the department. Only that department changes |
| Change what everyone with a role may do | **Users and roles > Roles and permissions** |
| Forgotten password or lost phone | **Users and roles > Password link** |
| Someone leaves the company | **Employees > Deactivate**. This also blocks their sign-in |
| Change who approves | **Departments**, or the employee's own record for an exception |
| Other steps for one department | **Workflows > Add department workflow** |
| Other steps for one employee | **Employees > Edit > Approval workflow**. Make more choices with **Workflows > Add workflow for chosen employees** |
| How long people were outside | **Reports > Employee time outside**. It counts from the recorded exit |
| Add a vehicle, or record a new odometer | **Vehicles** |
| Old passes with no official type | **Gate passes**, status "Old passes without an official type", then **Choose official type** |
| Who changed something | **Audit log** |
| An infected file was found | **Settings > System health > Files in quarantine**. Nobody can open it. Delete it when IT security agrees |
| How long approvals take | **Reports > Approval turnaround**. Save the filters you use often |
| Check that nobody altered the history | **Audit log > Check integrity**, monthly |

## The General Manager

Returnable, non-returnable, scrap and shipment passes end with the General Manager's approval. Give someone the **General Manager** role, or these requests cannot be sent. To change the steps, use **Workflows**.

## Good practice

- One account per person, with as few roles as possible.
- Turn on multi-factor sign-in for yourself, in **My Profile**.
- Keep at least two Super Admins. The last one cannot be removed.
- Super Admins cannot approve requests or record gate movements. This is deliberate.
