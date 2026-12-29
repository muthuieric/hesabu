-- ---------------------------------------------------------------- invitations
-- People join by invitation. An owner invites staff into a business. The person who runs this server (the operator) invites new businesses.
ALTER TABLE users ADD COLUMN may_create_business boolean NOT NULL DEFAULT false, ADD COLUMN is_operator boolean NOT NULL DEFAULT false;
UPDATE users SET is_operator = true WHERE id = (SELECT id FROM users ORDER BY created_at, id LIMIT 1); -- the first account belongs to whoever set this up
UPDATE users SET may_create_business = true; -- everyone who joined before invitations keeps what they had
CREATE TABLE invitations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid REFERENCES organizations(id), -- empty: this person may start their own business
  email      text NOT NULL,
  role       text,
  role_id    uuid,
  token_hash text NOT NULL UNIQUE,
  operator   boolean NOT NULL DEFAULT false, -- set only from the server's command line
  invited_by uuid REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (org_id IS NULL OR NOT operator),
  CHECK ((org_id IS NULL) = (role IS NULL)),
  CHECK ((role = 'custom') = (role_id IS NOT NULL) OR role IS NULL),
  FOREIGN KEY (org_id, role_id) REFERENCES roles (org_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX invitations_one ON invitations (coalesce(org_id, '00000000-0000-0000-0000-000000000000'), lower(email));
GRANT SELECT, INSERT, DELETE ON invitations TO hesabu_app;
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_org ON invitations USING (
  CASE WHEN org_id IS NULL THEN coalesce(current_setting('app.role', true), '') = 'operator' ELSE org_id = current_org() AND is_owner() END);
-- Someone opening a link has no account yet. This shows one invitation, and only to whoever holds its secret.
CREATE FUNCTION invitation_by_token(hash text) RETURNS TABLE (id uuid, org_id uuid, email text, role text, role_id uuid, operator boolean, business text, invited_by text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT i.id, i.org_id, i.email, i.role, i.role_id, i.operator, o.name, u.name FROM invitations i LEFT JOIN organizations o ON o.id = i.org_id LEFT JOIN users u ON u.id = i.invited_by
   WHERE i.token_hash = hash AND i.expires_at > now() $$;
REVOKE ALL ON FUNCTION invitation_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION invitation_by_token(text) TO hesabu_app;

-- ---------------------------------------------------------------- what a business uses
ALTER TABLE organizations DROP CONSTRAINT organizations_features_check;
ALTER TABLE organizations ALTER COLUMN features SET DEFAULT ARRAY['quotes','recurring','stock','projects','payroll','budgets','currencies','orders','leave'],
  ADD CONSTRAINT organizations_features_check CHECK (features <@ ARRAY['quotes','recurring','stock','projects','payroll','budgets','currencies','orders','leave']),
  ADD COLUMN taxes text[] NOT NULL DEFAULT ARRAY['vat','instalment'] CHECK (taxes <@ ARRAY['vat','tot','instalment'] AND NOT ('vat' = ANY(taxes) AND 'tot' = ANY(taxes)));
UPDATE organizations SET features = features || ARRAY['orders','leave'];

-- ---------------------------------------------------------------- purchase orders (LPOs)
ALTER TABLE documents DROP CONSTRAINT documents_kind_check, DROP CONSTRAINT documents_status_check;
ALTER TABLE documents
  ADD CONSTRAINT documents_kind_check CHECK (kind IN ('invoice','bill','quote','credit_note','order')),
  -- Quotes and orders are promises, not transactions, so they never reach the ledger.
  ADD CONSTRAINT documents_status_check CHECK (
    CASE WHEN kind IN ('quote','order') THEN status IN ('draft','issued','accepted','declined') AND entry_id IS NULL AND (status = 'draft' OR number IS NOT NULL)
         ELSE status IN ('draft','posted','void') AND (status = 'draft' OR (number IS NOT NULL AND entry_id IS NOT NULL)) END);

-- ---------------------------------------------------------------- eTIMS invoices received from suppliers
-- From the 2026 year of income KRA only accepts costs backed by an eTIMS invoice, unless the law exempts them.
ALTER TABLE documents ADD COLUMN etims_no text, ADD COLUMN etims_exempt boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT etims_no_on_bills CHECK (kind = 'bill' OR (etims_no IS NULL AND NOT etims_exempt));
ALTER TABLE expenses ADD COLUMN etims_no text, ADD COLUMN etims_exempt boolean NOT NULL DEFAULT false, ADD COLUMN supplier_pin text;

-- ---------------------------------------------------------------- tax returns filed
CREATE TABLE tax_filings (
  org_id    uuid NOT NULL REFERENCES organizations(id),
  tax       text NOT NULL,
  period    date NOT NULL,
  filed_on  date NOT NULL,
  reference text,
  filed_by  uuid NOT NULL REFERENCES users(id),
  PRIMARY KEY (org_id, tax, period)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON tax_filings TO hesabu_app;

-- ---------------------------------------------------------------- leave
ALTER TABLE employees ADD COLUMN leave_days numeric(5,2) NOT NULL DEFAULT 21 CHECK (leave_days BETWEEN 0 AND 365),
  ADD COLUMN leave_from date, ADD COLUMN leave_opening numeric(6,2) NOT NULL DEFAULT 0;
CREATE TABLE leave_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  employee_id uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('annual','sick','maternity','paternity','compassionate','unpaid')),
  starts      date NOT NULL,
  ends        date NOT NULL CHECK (ends >= starts),
  days        numeric(5,1) NOT NULL CHECK (days > 0),
  note        text,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id)
);
CREATE INDEX leave_entries_list ON leave_entries (org_id, employee_id, starts DESC);
GRANT SELECT, INSERT, DELETE ON leave_entries TO hesabu_app;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['tax_filings','leave_entries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY own_org ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
  END LOOP;
END $$;
CREATE POLICY pay_see    ON leave_entries AS RESTRICTIVE FOR SELECT USING (may('payroll', 'view'));
CREATE POLICY pay_add    ON leave_entries AS RESTRICTIVE FOR INSERT WITH CHECK (may('payroll', 'edit'));
CREATE POLICY pay_remove ON leave_entries AS RESTRICTIVE FOR DELETE USING (may('payroll', 'edit'));

-- A supplier's eTIMS invoice number may arrive after the bill is posted. It changes no amounts, so it may be filled in.
CREATE OR REPLACE FUNCTION guard_document() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE free text[] := ARRAY['status','amount_paid','base_paid','etims_no','etims_exempt'];
BEGIN
  IF OLD.status = 'draft' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' OR OLD.status = 'void' OR NEW.status = 'draft' OR (to_jsonb(NEW) - free) <> (to_jsonb(OLD) - free) THEN
    RAISE EXCEPTION 'A posted document cannot be changed. Void it and create a new one.' USING ERRCODE = 'HB002';
  END IF;
  RETURN NEW;
END $$;
