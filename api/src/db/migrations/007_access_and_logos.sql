-- Two-step sign-in. The app's secret is stored encrypted, and recovery codes only as hashes.
ALTER TABLE users ADD COLUMN mfa_on boolean NOT NULL DEFAULT false;
CREATE TABLE user_mfa (
  user_id   uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret    text NOT NULL,
  last_step bigint NOT NULL DEFAULT 0 -- the last code used, so the same code never works twice
);
CREATE TABLE user_recovery_codes (
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);
-- Given after a right password, and swapped for a session once the code is right too.
CREATE TABLE login_tickets (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
GRANT SELECT, INSERT, UPDATE, DELETE ON user_mfa TO hesabu_app;
GRANT SELECT, INSERT, DELETE ON user_recovery_codes, login_tickets TO hesabu_app;
ALTER TABLE user_mfa ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_recovery_codes ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON user_mfa            USING (user_id = current_user_id()) WITH CHECK (user_id = current_user_id());
CREATE POLICY own ON user_recovery_codes USING (user_id = current_user_id()) WITH CHECK (user_id = current_user_id());

ALTER TABLE organizations ADD COLUMN require_mfa boolean NOT NULL DEFAULT false, ADD COLUMN logo_id text, ADD COLUMN logo_version bigint;

-- Roles a business makes for itself. The ready-made ones are in api/src/common/access.ts.
CREATE TABLE roles (
  id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  name   text NOT NULL,
  can    jsonb NOT NULL,
  UNIQUE (org_id, id)
);
CREATE UNIQUE INDEX roles_name ON roles (org_id, lower(name));
GRANT SELECT, INSERT, UPDATE, DELETE ON roles TO hesabu_app;
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_org ON roles USING (org_id = current_org()) WITH CHECK (org_id = current_org());
CREATE POLICY see_own ON roles FOR SELECT USING (EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = roles.org_id AND m.user_id = current_user_id()));

ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD COLUMN role_id uuid,
  ADD CONSTRAINT memberships_role_check CHECK (role IN ('owner','accountant','sales','purchases','payroll','viewer','custom')),
  ADD CONSTRAINT memberships_custom CHECK ((role = 'custom') = (role_id IS NOT NULL)),
  ADD FOREIGN KEY (org_id, role_id) REFERENCES roles (org_id, id);

-- The API checks permissions on every request. These rules are a second lock in the database itself, on what would hurt most:
-- who can see pay, who can change people and roles, and who can change the business and its connections.
-- RESTRICTIVE means they apply on top of the rule that keeps businesses apart.
CREATE FUNCTION may(area text, wanted text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE nullif(current_setting('app.can', true), '')::jsonb ->> area WHEN 'edit' THEN true WHEN 'view' THEN wanted = 'view' ELSE false END $$;
CREATE FUNCTION is_owner() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('app.role', true), '') = 'owner' $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['employees','payroll_runs','payslips'] LOOP
    EXECUTE format('CREATE POLICY pay_see ON %I AS RESTRICTIVE FOR SELECT USING (may(''payroll'', ''view''))', t);
    EXECUTE format('CREATE POLICY pay_add ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (may(''payroll'', ''edit''))', t);
    EXECUTE format('CREATE POLICY pay_change ON %I AS RESTRICTIVE FOR UPDATE USING (may(''payroll'', ''edit''))', t);
    EXECUTE format('CREATE POLICY pay_remove ON %I AS RESTRICTIVE FOR DELETE USING (may(''payroll'', ''edit''))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['memberships','roles','organizations','mpesa_settings','etims_settings'] LOOP
    EXECUTE format('CREATE POLICY owner_add ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (is_owner())', t);
    EXECUTE format('CREATE POLICY owner_change ON %I AS RESTRICTIVE FOR UPDATE USING (is_owner())', t);
    EXECUTE format('CREATE POLICY owner_remove ON %I AS RESTRICTIVE FOR DELETE USING (is_owner())', t);
  END LOOP;
END $$;
