-- Required reference data (not demo data). Values listed as "proposed" in docs/SRS.md need business confirmation.
INSERT INTO permissions (key, description) VALUES
 ('pass.create.employee','Request employee gate passes'),
 ('pass.create.visitor','Request visitor gate passes'),
 ('pass.create.material','Request material gate passes'),
 ('pass.create.asset','Request asset gate passes'),
 ('pass.create.vehicle','Request vehicle gate passes'),
 ('pass.create.on_behalf','Request employee passes for another employee'),
 ('pass.view.department','View passes of permitted departments'),
 ('pass.view.all','View all passes'),
 ('pass.revoke','Revoke issued passes'),
 ('approval.decide','Approve or reject assigned requests'),
 ('gate.record','Verify passes and record movements at assigned gates'),
 ('gate.monitor','Monitor activity at all gates'),
 ('incident.report','Report security incidents'),
 ('incident.manage','View and resolve all security incidents'),
 ('employee.view','View employee records'),
 ('employee.manage','Create, edit and import employees'),
 ('department.manage','Manage departments and their approvers'),
 ('gate.manage','Manage gates and officer assignments'),
 ('report.view','View reports'),
 ('report.export','Export reports'),
 ('user.manage','Manage user accounts'),
 ('role.manage','Manage roles and permissions'),
 ('workflow.manage','Manage approval workflows and pass reasons'),
 ('settings.manage','Manage system settings'),
 ('audit.view','View audit logs'),
 ('system.health','View system health');

INSERT INTO roles (key, name, description, is_system) VALUES
 ('SUPER_ADMIN','Super Admin','System administration. Holds no approval or gate-recording authority.',true),
 ('HR_ADMIN','Admin / HR','Employees, departments, visitors and reports',true),
 ('MANAGER','Manager','Second-level approver',true),
 ('EXECUTIVE','Executive','First-level approver',true),
 ('SECURITY','Security Officer','Gate verification and movement recording',true),
 ('EMPLOYEE','Employee','Own gate pass requests',true);

INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, p.key FROM roles r JOIN permissions p ON
 (r.key='SUPER_ADMIN' AND p.key NOT IN ('approval.decide','gate.record','pass.create.on_behalf')) OR
 (r.key='HR_ADMIN' AND p.key IN ('pass.create.employee','pass.create.visitor','pass.create.on_behalf','pass.view.all','gate.monitor',
   'employee.view','employee.manage','department.manage','report.view','report.export','incident.report')) OR
 (r.key='MANAGER' AND p.key IN ('pass.create.employee','pass.create.visitor','pass.create.material','pass.create.asset','pass.create.vehicle',
   'pass.view.department','pass.revoke','approval.decide','report.view','report.export','incident.report')) OR
 (r.key='EXECUTIVE' AND p.key IN ('pass.create.employee','pass.create.visitor','pass.create.material','pass.create.asset','pass.create.vehicle',
   'pass.view.department','approval.decide','incident.report')) OR
 (r.key='SECURITY' AND p.key IN ('gate.record','incident.report','pass.create.visitor')) OR
 (r.key='EMPLOYEE' AND p.key IN ('pass.create.employee','pass.create.visitor','pass.create.material','pass.create.asset','pass.create.vehicle'));

INSERT INTO workflow_definitions (name, pass_type) VALUES
 ('Employee default','EMPLOYEE'),('Visitor default','VISITOR'),('Material default','MATERIAL'),
 ('Asset default','ASSET'),('Vehicle default','VEHICLE');
INSERT INTO workflow_steps (workflow_id, step_no, name, approver_kind, remind_after_hours)
SELECT id, 1, 'Executive approval', 'EXECUTIVE', 4 FROM workflow_definitions WHERE pass_type <> 'VISITOR'
UNION ALL SELECT id, 2, 'Manager approval', 'MANAGER', 4 FROM workflow_definitions WHERE pass_type <> 'VISITOR'
UNION ALL SELECT id, 1, 'Host approval', 'HOST', 2 FROM workflow_definitions WHERE pass_type = 'VISITOR';

INSERT INTO pass_reasons (pass_type, name, return_required) VALUES
 ('EMPLOYEE','Official duty',true),('EMPLOYEE','Personal',true),('EMPLOYEE','Medical',true),
 ('EMPLOYEE','Temporary exit',true),('EMPLOYEE','Early departure',false),('EMPLOYEE','Other',true),
 ('VISITOR','Meeting',true),('VISITOR','Maintenance or service',true),('VISITOR','Interview',true),
 ('VISITOR','Audit or inspection',true),('VISITOR','Other',true),
 ('MATERIAL','Returnable material',true),('MATERIAL','Non-returnable material',false),
 ('ASSET','External repair',true),('ASSET','Calibration',true),('ASSET','Temporary transfer',true),('ASSET','Permanent transfer',false),
 ('VEHICLE','Delivery',true),('VEHICLE','Collection',true),('VEHICLE','Other',true);

INSERT INTO notification_templates (event_type, title, body) VALUES
 ('APPROVAL_REQUIRED','Approval required: {passNo}','{requester} submitted a {type} gate pass that needs your decision.'),
 ('PASS_SUBMITTED','Request submitted: {passNo}','Your {type} gate pass request was submitted for approval.'),
 ('PASS_STEP_APPROVED','Approved at one level: {passNo}','{step} was completed. The request has moved to the next level.'),
 ('PASS_REJECTED','Request rejected: {passNo}','Reason: {note}'),
 ('PASS_ISSUED','Gate pass issued: {passNo}','The digital gate pass is ready to use at the gate.'),
 ('PASS_REVOKED','Gate pass revoked: {passNo}','Reason: {note}'),
 ('PASS_EXPIRED','Gate pass expired: {passNo}','The pass was not used within its validity period.'),
 ('RETURN_DUE_SOON','Return due soon: {passNo}','The expected return time is approaching.'),
 ('RETURN_OVERDUE','Return overdue: {passNo}','The expected return time has passed and no return is recorded.'),
 ('SECURITY_INCIDENT','Security incident: {title}','Severity {severity}. Open the incident for details.'),
 ('ACCOUNT_SECURITY','Account security notice','{note}');

INSERT INTO system_settings (key, value) VALUES
 ('branding.company_name','"Flexicare Lanka (Pvt) Ltd"'),
 ('branding.accent','"#0f766e"'),
 ('modules.visitor','true'),('modules.material','true'),('modules.asset','true'),('modules.vehicle','false'),
 ('pass.early_minutes','60'),
 ('pass.late_minutes.employee','240'),('pass.late_minutes.visitor','480'),
 ('pass.late_minutes.material','1440'),('pass.late_minutes.asset','1440'),('pass.late_minutes.vehicle','480'),
 ('pass.due_soon_minutes','30'),
 ('approval.distinct_approvers','true'),
 ('gate.min_seconds_between_movements','15'),
 ('gate.enforce_operating_hours','false'),
 ('gate.allow_manual_lookup','true'),
 ('auth.session_idle_minutes','60'),('auth.session_max_hours','12');
