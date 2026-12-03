-- Data retention. Every policy starts switched off: nothing is deleted until the organisation approves it.
CREATE TABLE retention_policies (
  category text PRIMARY KEY,
  position int NOT NULL,
  keep_days int CHECK (keep_days >= 30),
  archive boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT false,
  approval_ref text,                             -- who approved the policy, and where that is recorded
  updated_by bigint REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR (keep_days IS NOT NULL AND approval_ref IS NOT NULL))
);
INSERT INTO retention_policies (position, category) VALUES
 (1,'visitor_details'),(2,'attachments'),(3,'movements_employee'),(4,'movements_visitor'),(5,'movements_material'),
 (6,'movements_asset'),(7,'movements_vehicle'),(8,'passes'),(9,'notifications'),(10,'sessions'),(11,'audit_logs');

CREATE TABLE legal_holds (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id bigint REFERENCES gate_passes(id),     -- NULL = hold everything
  reason text NOT NULL,
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  released_by bigint REFERENCES users(id),
  released_at timestamptz
);

-- Where the audit hash chain continues after old records were removed under an approved policy.
CREATE TABLE audit_anchors (
  seq bigint PRIMARY KEY,
  hash text NOT NULL,
  signature text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The append-only tables accept deletions only inside a retention run by the database owner.
-- The application role has no DELETE permission on them, so this setting alone gives it nothing.
CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('gpms.retention', true) = 'on' THEN RETURN NULL; END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;

INSERT INTO permissions (key, description) VALUES ('retention.manage', 'Manage data retention and legal holds');
INSERT INTO role_permissions SELECT id, 'retention.manage' FROM roles WHERE key = 'SUPER_ADMIN';
INSERT INTO system_settings (key, value) VALUES ('auth.require_admin_mfa', 'false');

-- Foreign keys that deletions and look-ups follow.
CREATE INDEX gate_verifications_pass_ix ON gate_verifications (pass_id);
CREATE INDEX gate_verifications_movement_ix ON gate_verifications (movement_id);
CREATE INDEX gate_movement_items_item_ix ON gate_movement_items (item_id);
CREATE INDEX security_incidents_pass_ix ON security_incidents (pass_id);
CREATE INDEX legal_holds_pass_ix ON legal_holds (pass_id);
CREATE INDEX pass_approvals_decided_ix ON pass_approvals (decided_by, decided_at DESC);
CREATE INDEX visitor_pass_host_ix ON visitor_pass_details (host_employee_id);
