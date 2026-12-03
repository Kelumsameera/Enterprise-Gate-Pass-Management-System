-- GPMS core schema. All timestamps are timestamptz (UTC); the UI renders Asia/Colombo.

CREATE TABLE departments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{1,20}$'),
  name text NOT NULL UNIQUE,
  parent_id bigint REFERENCES departments(id),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE TABLE employees (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_no text NOT NULL,
  full_name text NOT NULL,
  department_id bigint NOT NULL REFERENCES departments(id),
  designation text NOT NULL DEFAULT '',
  email text,
  phone text,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  joined_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX employees_no_uq ON employees (upper(employee_no));
CREATE INDEX employees_department_ix ON employees (department_id);

-- Department-level approvers; employee_supervisors overrides them per employee.
CREATE TABLE department_supervisors (
  department_id bigint NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('EXECUTIVE','MANAGER')),
  supervisor_id bigint NOT NULL REFERENCES employees(id),
  PRIMARY KEY (department_id, level)
);
CREATE TABLE employee_supervisors (
  employee_id bigint NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('EXECUTIVE','MANAGER')),
  supervisor_id bigint NOT NULL REFERENCES employees(id),
  PRIMARY KEY (employee_id, level),
  CHECK (employee_id <> supervisor_id)
);

CREATE TABLE users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username text NOT NULL,
  display_name text NOT NULL,
  email text,
  employee_id bigint UNIQUE REFERENCES employees(id),
  password_hash text,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACTIVE','SUSPENDED')),
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  mfa_secret_enc text,
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_last_step bigint NOT NULL DEFAULT 0,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_uq ON users (lower(username));

CREATE TABLE roles (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key text NOT NULL UNIQUE,
  name text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  is_system boolean NOT NULL DEFAULT false
);
CREATE TABLE permissions (
  key text PRIMARY KEY,
  description text NOT NULL
);
CREATE TABLE role_permissions (
  role_id bigint NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES permissions(key) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_key)
);
CREATE TABLE user_roles (
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id bigint NOT NULL REFERENCES roles(id),
  PRIMARY KEY (user_id, role_id)
);
-- Extra departments a user may see, beyond their own and those they supervise.
CREATE TABLE user_departments (
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  department_id bigint NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, department_id)
);

CREATE TABLE sessions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  csrf_token text NOT NULL,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_user_ix ON sessions (user_id);

-- One-time account activation / password reset links (hash only).
CREATE TABLE password_tokens (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{1,20}$'),
  name text NOT NULL UNIQUE,
  location text NOT NULL DEFAULT '',
  direction text NOT NULL DEFAULT 'BOTH' CHECK (direction IN ('IN','OUT','BOTH')),
  opens_at time,
  closes_at time,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE gate_assignments (
  gate_id bigint NOT NULL REFERENCES gates(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (gate_id, user_id)
);

-- Versioned workflows: editing creates a new version; submitted passes keep a snapshot.
CREATE TABLE workflow_definitions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  pass_type text NOT NULL CHECK (pass_type IN ('EMPLOYEE','VISITOR','MATERIAL','ASSET','VEHICLE')),
  department_id bigint REFERENCES departments(id),
  version int NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX workflow_active_uq ON workflow_definitions (pass_type, coalesce(department_id, 0)) WHERE is_active;
CREATE TABLE workflow_steps (
  workflow_id bigint NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
  step_no int NOT NULL CHECK (step_no > 0),
  name text NOT NULL,
  approver_kind text NOT NULL CHECK (approver_kind IN ('EXECUTIVE','MANAGER','HOST','ROLE','USER')),
  role_id bigint REFERENCES roles(id),
  user_id bigint REFERENCES users(id),
  fallback_role_id bigint REFERENCES roles(id),
  remind_after_hours int CHECK (remind_after_hours > 0),
  escalate_after_hours int CHECK (escalate_after_hours > 0),
  escalation_role_id bigint REFERENCES roles(id),
  PRIMARY KEY (workflow_id, step_no),
  CHECK (approver_kind <> 'ROLE' OR role_id IS NOT NULL),
  CHECK (approver_kind <> 'USER' OR user_id IS NOT NULL),
  CHECK (escalate_after_hours IS NULL OR escalation_role_id IS NOT NULL)
);

CREATE TABLE pass_reasons (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_type text NOT NULL CHECK (pass_type IN ('EMPLOYEE','VISITOR','MATERIAL','ASSET','VEHICLE')),
  name text NOT NULL,
  return_required boolean NOT NULL DEFAULT false,
  attachment_required boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (pass_type, name)
);

CREATE SEQUENCE gate_pass_number_seq;

CREATE TABLE gate_passes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_no text NOT NULL UNIQUE,
  type text NOT NULL CHECK (type IN ('EMPLOYEE','VISITOR','MATERIAL','ASSET','VEHICLE')),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN
    ('DRAFT','PENDING_EXECUTIVE','PENDING_MANAGER','PENDING_APPROVAL','APPROVED','ISSUED','ACTIVE',
     'COMPLETED','REJECTED','CANCELLED','EXPIRED','REVOKED')),
  requester_id bigint NOT NULL REFERENCES users(id),
  department_id bigint NOT NULL REFERENCES departments(id),
  reason_id bigint NOT NULL REFERENCES pass_reasons(id),
  purpose text NOT NULL,
  gate_id bigint REFERENCES gates(id),           -- NULL = any active gate
  first_direction text NOT NULL CHECK (first_direction IN ('IN','OUT')),
  return_required boolean NOT NULL,
  starts_at timestamptz NOT NULL,                -- expected first movement
  return_due_at timestamptz,
  valid_from timestamptz,                        -- window for the first movement
  valid_until timestamptz,
  submitted_at timestamptz,
  issued_at timestamptz,
  completed_at timestamptz,
  closed_reason text,
  overdue_notified_at timestamptz,
  due_soon_notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (return_due_at IS NULL OR return_due_at > starts_at),
  CHECK (NOT return_required OR return_due_at IS NOT NULL)
);
CREATE INDEX gate_passes_status_ix ON gate_passes (status, type);
CREATE INDEX gate_passes_requester_ix ON gate_passes (requester_id, created_at DESC);
CREATE INDEX gate_passes_department_ix ON gate_passes (department_id, created_at DESC);
CREATE INDEX gate_passes_created_ix ON gate_passes (created_at DESC);
CREATE INDEX gate_passes_due_ix ON gate_passes (return_due_at) WHERE status = 'ACTIVE';

CREATE TABLE employee_pass_details (
  pass_id bigint PRIMARY KEY REFERENCES gate_passes(id) ON DELETE CASCADE,
  employee_id bigint NOT NULL REFERENCES employees(id),
  employee_no text NOT NULL,                     -- snapshot at request time
  full_name text NOT NULL,
  designation text NOT NULL
);
CREATE INDEX employee_pass_employee_ix ON employee_pass_details (employee_id);

CREATE TABLE visitor_pass_details (
  pass_id bigint PRIMARY KEY REFERENCES gate_passes(id) ON DELETE CASCADE,
  visitor_name text NOT NULL,
  company text NOT NULL DEFAULT '',
  contact_enc text,                              -- AES-256-GCM
  host_employee_id bigint NOT NULL REFERENCES employees(id),
  vehicle_no text,
  badge_no text
);
CREATE TABLE material_pass_details (
  pass_id bigint PRIMARY KEY REFERENCES gate_passes(id) ON DELETE CASCADE,
  party text NOT NULL,                           -- supplier or destination
  reference_no text NOT NULL DEFAULT ''
);
CREATE TABLE asset_pass_details (
  pass_id bigint PRIMARY KEY REFERENCES gate_passes(id) ON DELETE CASCADE,
  destination text NOT NULL,
  responsible_employee_id bigint NOT NULL REFERENCES employees(id)
);
CREATE TABLE vehicle_pass_details (
  pass_id bigint PRIMARY KEY REFERENCES gate_passes(id) ON DELETE CASCADE,
  registration_no text NOT NULL,
  driver_name text NOT NULL,
  transport_company text NOT NULL DEFAULT '',
  vehicle_type text NOT NULL DEFAULT '',
  reference_no text NOT NULL DEFAULT ''
);
-- Line items shared by material and asset passes.
CREATE TABLE gate_pass_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id bigint NOT NULL REFERENCES gate_passes(id) ON DELETE CASCADE,
  line_no int NOT NULL,
  code text NOT NULL,
  description text NOT NULL,
  serial_no text,
  condition text,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  uom text NOT NULL,
  returned_qty numeric(14,3) NOT NULL DEFAULT 0,
  UNIQUE (pass_id, line_no),
  CHECK (returned_qty >= 0 AND returned_qty <= quantity)
);

-- Workflow snapshot + decisions for a submitted pass.
CREATE TABLE pass_approvals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id bigint NOT NULL REFERENCES gate_passes(id) ON DELETE CASCADE,
  workflow_id bigint NOT NULL REFERENCES workflow_definitions(id),
  step_no int NOT NULL,
  name text NOT NULL,
  approver_kind text NOT NULL,
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','PENDING','APPROVED','REJECTED','VOID')),
  remind_after_hours int,
  escalate_after_hours int,
  escalation_role_id bigint REFERENCES roles(id),
  activated_at timestamptz,
  reminded_at timestamptz,
  escalated_at timestamptz,
  decided_by bigint REFERENCES users(id),
  on_behalf_of bigint REFERENCES users(id),
  decided_at timestamptz,
  comment text,
  UNIQUE (pass_id, step_no),
  CHECK (status NOT IN ('APPROVED','REJECTED') OR decided_by IS NOT NULL),
  CHECK (status <> 'REJECTED' OR length(coalesce(comment, '')) > 0)
);
CREATE INDEX pass_approvals_pending_ix ON pass_approvals (pass_id) WHERE status = 'PENDING';
CREATE TABLE approval_assignees (
  approval_id bigint NOT NULL REFERENCES pass_approvals(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id),
  PRIMARY KEY (approval_id, user_id)
);
CREATE INDEX approval_assignees_user_ix ON approval_assignees (user_id);
CREATE TABLE approval_delegations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_user_id bigint NOT NULL REFERENCES users(id),
  to_user_id bigint NOT NULL REFERENCES users(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text NOT NULL DEFAULT '',
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_user_id <> to_user_id),
  CHECK (ends_at > starts_at)
);

CREATE TABLE pass_status_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id bigint NOT NULL REFERENCES gate_passes(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  actor_id bigint REFERENCES users(id),          -- NULL = system
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pass_status_history_ix ON pass_status_history (pass_id, id);

CREATE TABLE qr_tokens (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id bigint NOT NULL REFERENCES gate_passes(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  token_enc text NOT NULL,                       -- so the holder can re-display the QR
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX qr_tokens_live_uq ON qr_tokens (pass_id) WHERE revoked_at IS NULL;

CREATE TABLE gate_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id bigint NOT NULL REFERENCES gate_passes(id),
  sequence_no int NOT NULL,
  gate_id bigint NOT NULL REFERENCES gates(id),
  direction text NOT NULL CHECK (direction IN ('IN','OUT')),
  officer_id bigint NOT NULL REFERENCES users(id),
  method text NOT NULL CHECK (method IN ('QR','MANUAL')),
  note text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pass_id, sequence_no)                  -- a movement step can be recorded once only
);
CREATE INDEX gate_movements_time_ix ON gate_movements (occurred_at DESC);
CREATE INDEX gate_movements_gate_ix ON gate_movements (gate_id, occurred_at DESC);
CREATE TABLE gate_movement_items (
  movement_id bigint NOT NULL REFERENCES gate_movements(id),
  item_id bigint NOT NULL REFERENCES gate_pass_items(id),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (movement_id, item_id)
);
-- Short-lived, single-use link between "verified" and "confirmed".
CREATE TABLE gate_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pass_id bigint NOT NULL REFERENCES gate_passes(id) ON DELETE CASCADE,
  gate_id bigint NOT NULL REFERENCES gates(id),
  officer_id bigint NOT NULL REFERENCES users(id),
  method text NOT NULL,
  sequence_no int NOT NULL,
  expires_at timestamptz NOT NULL,
  movement_id bigint REFERENCES gate_movements(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE attachments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id bigint REFERENCES gate_passes(id) ON DELETE CASCADE,
  employee_id bigint UNIQUE REFERENCES employees(id) ON DELETE CASCADE,  -- profile photo
  filename text NOT NULL,
  mime text NOT NULL,
  size int NOT NULL,
  storage_key text NOT NULL UNIQUE,
  uploaded_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(pass_id, employee_id) = 1)
);
CREATE INDEX attachments_pass_ix ON attachments (pass_id);

CREATE TABLE security_incidents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gate_id bigint REFERENCES gates(id),
  pass_id bigint REFERENCES gate_passes(id),
  severity text NOT NULL CHECK (severity IN ('LOW','MEDIUM','HIGH')),
  title text NOT NULL,
  description text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED')),
  resolution text,
  reported_by bigint NOT NULL REFERENCES users(id),
  resolved_by bigint REFERENCES users(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Transactional outbox: written with the business change, delivered by the worker.
CREATE TABLE app_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type text NOT NULL,
  payload jsonb NOT NULL,
  user_ids bigint[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX app_events_todo_ix ON app_events (id) WHERE processed_at IS NULL;

CREATE TABLE notification_templates (
  event_type text PRIMARY KEY,
  title text NOT NULL,
  body text NOT NULL,
  email_enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id bigint NOT NULL REFERENCES app_events(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  link text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, user_id)
);
CREATE INDEX notifications_user_ix ON notifications (user_id, id DESC);
CREATE TABLE notification_deliveries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id bigint NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('EMAIL','SMS','PUSH')),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED','NOT_CONFIGURED')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  sent_at timestamptz,
  UNIQUE (notification_id, channel)
);
CREATE INDEX notification_deliveries_todo_ix ON notification_deliveries (next_attempt_at) WHERE status = 'PENDING';
CREATE TABLE notification_preferences (
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type text NOT NULL REFERENCES notification_templates(event_type) ON DELETE CASCADE,
  email boolean NOT NULL,
  PRIMARY KEY (user_id, event_type)
);

CREATE TABLE system_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by bigint REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id bigint REFERENCES users(id),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  before jsonb,
  after jsonb,
  request_id text,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_time_ix ON audit_logs (created_at DESC);
CREATE INDEX audit_logs_entity_ix ON audit_logs (entity_type, entity_id);
-- Keyed hash chain over audit_logs, written by a background sealer.
CREATE TABLE audit_seals (
  seq bigint PRIMARY KEY,
  log_id bigint NOT NULL UNIQUE REFERENCES audit_logs(id),
  hash text NOT NULL
);

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER audit_logs_ro BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_logs EXECUTE FUNCTION forbid_change();
CREATE TRIGGER audit_seals_ro BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_seals EXECUTE FUNCTION forbid_change();
CREATE TRIGGER gate_movements_ro BEFORE UPDATE OR DELETE OR TRUNCATE ON gate_movements EXECUTE FUNCTION forbid_change();
CREATE TRIGGER gate_movement_items_ro BEFORE UPDATE OR DELETE OR TRUNCATE ON gate_movement_items EXECUTE FUNCTION forbid_change();
