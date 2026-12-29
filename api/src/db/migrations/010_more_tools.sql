-- Discounts, credit limits, supplier credits, approvals, reminders, staff loans, assets, branches, batches, a till, plans, API keys.

-- ---------------------------------------------------------------- who is asking
CREATE FUNCTION is_operator() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('app.role', true), '') = 'operator' $$;

-- ---------------------------------------------------------------- branches
CREATE TABLE locations (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id    uuid NOT NULL REFERENCES organizations(id),
  name      text NOT NULL,
  address   text,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (org_id, id), UNIQUE (org_id, name)
);
ALTER TABLE journal_lines ADD COLUMN location_id uuid, ADD FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id);
ALTER TABLE expenses      ADD COLUMN location_id uuid, ADD FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id);

-- ---------------------------------------------------------------- documents: discounts, supplier credits, branch and batch
ALTER TABLE documents DROP CONSTRAINT documents_kind_check,
  ADD CONSTRAINT documents_kind_check CHECK (kind IN ('invoice','bill','quote','credit_note','order','supplier_credit')),
  DROP CONSTRAINT etims_no_on_bills,
  ADD CONSTRAINT etims_no_on_bills CHECK (kind IN ('bill','supplier_credit') OR (etims_no IS NULL AND NOT etims_exempt)),
  ADD COLUMN location_id uuid, ADD FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id);
ALTER TABLE document_lines ADD COLUMN discount_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100),
  ADD COLUMN batch text, ADD COLUMN expires_on date;
ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_source_type_check,
  ADD CONSTRAINT journal_entries_source_type_check CHECK (source_type IN ('manual','invoice','bill','payment','expense','credit_note','payroll','stock','supplier_credit','asset','loan','till','opening'));
ALTER TABLE payments DROP CONSTRAINT payments_kind_check, ADD CONSTRAINT payments_kind_check CHECK (kind IN ('received','made','refund','refund_in')),
  DROP CONSTRAINT refunds_have_no_withholding, ADD CONSTRAINT refunds_have_no_withholding CHECK (kind IN ('received','made') OR (wht = 0 AND vat_withheld = 0));
ALTER TABLE contacts ADD COLUMN credit_limit numeric(18,2) CHECK (credit_limit >= 0), ADD COLUMN no_reminders boolean NOT NULL DEFAULT false, ADD COLUMN is_walk_in boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX one_walk_in ON contacts (org_id) WHERE is_walk_in;

ALTER TABLE items ADD COLUMN barcode text, ADD COLUMN track_batches boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX items_barcode ON items (org_id, barcode) WHERE barcode IS NOT NULL;
-- No branch means the main store, so nothing recorded before today has to change.
ALTER TABLE stock_moves ADD COLUMN location_id uuid, ADD COLUMN batch text, ADD COLUMN expires_on date, ADD FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id);
CREATE INDEX stock_moves_place ON stock_moves (org_id, item_id, location_id, batch);

-- ---------------------------------------------------------------- what a business uses, and approvals
ALTER TABLE organizations DROP CONSTRAINT organizations_features_check,
  ADD CONSTRAINT organizations_features_check CHECK (features <@ ARRAY['quotes','recurring','stock','projects','payroll','budgets','currencies','orders','leave','assets','till','locations']),
  ALTER COLUMN features SET DEFAULT ARRAY['quotes','recurring','stock','projects','payroll','budgets','currencies','orders','leave','assets','till','locations'],
  ADD COLUMN approval_limit numeric(18,2) CHECK (approval_limit >= 0);
UPDATE organizations SET features = features || ARRAY['assets','locations'] || CASE WHEN 'stock' = ANY (features) THEN ARRAY['till'] ELSE ARRAY[]::text[] END;
ALTER TABLE memberships ADD COLUMN can_approve boolean NOT NULL DEFAULT false;
CREATE TABLE approval_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  kind         text NOT NULL CHECK (kind IN ('payment','expense','tax','payroll','journal','loan')),
  area         text NOT NULL,
  summary      text NOT NULL,
  amount       numeric(18,2) NOT NULL,
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','declined','cancelled')),
  note         text,
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by   uuid REFERENCES users(id),
  decided_at   timestamptz,
  -- The whole point: nobody approves their own request.
  CHECK (status NOT IN ('approved','declined') OR (decided_by IS NOT NULL AND decided_by <> requested_by))
);
CREATE INDEX approval_waiting ON approval_requests (org_id, status);
CREATE FUNCTION guard_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'waiting' OR (NEW.org_id, NEW.kind, NEW.area, NEW.amount, NEW.payload, NEW.requested_by) IS DISTINCT FROM (OLD.org_id, OLD.kind, OLD.area, OLD.amount, OLD.payload, OLD.requested_by) THEN
    RAISE EXCEPTION 'This request was already decided.' USING ERRCODE = 'HB007';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_approval BEFORE UPDATE ON approval_requests FOR EACH ROW EXECUTE FUNCTION guard_approval();

-- ---------------------------------------------------------------- reminders and SMS
CREATE TABLE reminder_settings (
  org_id     uuid PRIMARY KEY REFERENCES organizations(id),
  is_active  boolean NOT NULL DEFAULT false,
  days       int[] NOT NULL DEFAULT ARRAY[-3, 1, 7, 14] CHECK (cardinality(days) BETWEEN 1 AND 8),
  by_email   boolean NOT NULL DEFAULT true,
  by_sms     boolean NOT NULL DEFAULT false,
  updated_by uuid NOT NULL REFERENCES users(id)
);
CREATE TABLE sms_settings (
  org_id     uuid PRIMARY KEY REFERENCES organizations(id),
  username   text NOT NULL,
  api_key    text NOT NULL,
  sender     text,
  updated_by uuid NOT NULL REFERENCES users(id)
);
CREATE TABLE reminders_sent (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES organizations(id),
  document_id uuid NOT NULL,
  step        int,
  channel     text NOT NULL CHECK (channel IN ('email','sms')),
  recipient   text NOT NULL,
  error       text,
  tries       int NOT NULL DEFAULT 1,
  at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, document_id) REFERENCES documents(org_id, id)
);
CREATE UNIQUE INDEX one_reminder ON reminders_sent (document_id, step, channel) WHERE step IS NOT NULL;
CREATE INDEX reminders_recent ON reminders_sent (org_id, at);

-- ---------------------------------------------------------------- payroll: exemption, loans and regular deductions
ALTER TABLE employees ADD COLUMN tax_exempt numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax_exempt >= 0), ADD COLUMN exempt_certificate text, ADD COLUMN exempt_until date;
ALTER TABLE payslips ADD COLUMN exempt numeric(18,2) NOT NULL DEFAULT 0;
CREATE TABLE staff_loans (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  employee_id  uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('advance','loan','helb','sacco','other')),
  name         text NOT NULL,
  reference    text,
  total        numeric(18,2) CHECK (total > 0),
  balance      numeric(18,2) CHECK (balance >= 0 AND balance <= total),
  monthly      numeric(18,2) NOT NULL CHECK (monthly > 0),
  starts       date NOT NULL,
  is_active    boolean NOT NULL DEFAULT true,
  entry_id     uuid,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees(org_id, id),
  FOREIGN KEY (org_id, entry_id) REFERENCES journal_entries(org_id, id),
  CHECK ((total IS NULL) = (balance IS NULL)),
  CHECK (kind NOT IN ('advance','loan') OR total IS NOT NULL)
);

-- ---------------------------------------------------------------- fixed assets
CREATE TABLE assets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  number          text NOT NULL,
  name            text NOT NULL,
  serial          text,
  asset_account_id   uuid NOT NULL,
  depreciation_account_id uuid NOT NULL,
  expense_account_id uuid NOT NULL,
  location_id     uuid,
  bought_on       date NOT NULL,
  cost            numeric(18,2) NOT NULL CHECK (cost > 0),
  residual        numeric(18,2) NOT NULL DEFAULT 0 CHECK (residual >= 0),
  method          text NOT NULL CHECK (method IN ('straight','reducing','none')),
  months          int CHECK (months BETWEEN 1 AND 1200),
  percent         numeric(7,4) CHECK (percent > 0 AND percent <= 100),
  starts          date NOT NULL,
  opening         numeric(18,2) NOT NULL DEFAULT 0 CHECK (opening >= 0),
  depreciated     numeric(18,2) NOT NULL DEFAULT 0 CHECK (depreciated >= 0),
  done_through    date,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','sold')),
  entry_id        uuid,
  sold_on         date,
  sold_for        numeric(18,2),
  sold_entry_id   uuid,
  created_by      uuid NOT NULL REFERENCES users(id),
  UNIQUE (org_id, id), UNIQUE (org_id, number),
  FOREIGN KEY (org_id, asset_account_id) REFERENCES accounts(org_id, id),
  FOREIGN KEY (org_id, depreciation_account_id) REFERENCES accounts(org_id, id),
  FOREIGN KEY (org_id, expense_account_id) REFERENCES accounts(org_id, id),
  FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id),
  FOREIGN KEY (org_id, entry_id) REFERENCES journal_entries(org_id, id),
  FOREIGN KEY (org_id, sold_entry_id) REFERENCES journal_entries(org_id, id),
  CHECK (residual <= cost AND opening + depreciated <= cost),
  CHECK ((method = 'straight') = (months IS NOT NULL) AND (method = 'reducing') = (percent IS NOT NULL))
);
CREATE TABLE asset_depreciation (
  org_id   uuid NOT NULL REFERENCES organizations(id),
  asset_id uuid NOT NULL,
  month    date NOT NULL,
  amount   numeric(18,2) NOT NULL CHECK (amount > 0),
  entry_id uuid NOT NULL,
  PRIMARY KEY (asset_id, month),
  FOREIGN KEY (org_id, asset_id) REFERENCES assets(org_id, id),
  FOREIGN KEY (org_id, entry_id) REFERENCES journal_entries(org_id, id)
);

-- ---------------------------------------------------------------- the till
CREATE TABLE tills (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  name             text NOT NULL,
  location_id      uuid,
  cash_account_id  uuid NOT NULL,
  mpesa_account_id uuid,
  card_account_id  uuid,
  is_active        boolean NOT NULL DEFAULT true,
  UNIQUE (org_id, id), UNIQUE (org_id, name),
  FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id),
  FOREIGN KEY (org_id, cash_account_id) REFERENCES accounts(org_id, id),
  FOREIGN KEY (org_id, mpesa_account_id) REFERENCES accounts(org_id, id),
  FOREIGN KEY (org_id, card_account_id) REFERENCES accounts(org_id, id)
);
CREATE TABLE till_shifts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  till_id    uuid NOT NULL,
  opened_by  uuid NOT NULL REFERENCES users(id),
  opened_at  timestamptz NOT NULL DEFAULT now(),
  float      numeric(18,2) NOT NULL CHECK (float >= 0),
  closed_by  uuid REFERENCES users(id),
  closed_at  timestamptz,
  expected   numeric(18,2),
  paid_out   numeric(18,2) NOT NULL DEFAULT 0 CHECK (paid_out >= 0),
  counted    numeric(18,2) CHECK (counted >= 0),
  note       text,
  entry_id   uuid,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, till_id) REFERENCES tills(org_id, id),
  FOREIGN KEY (org_id, entry_id) REFERENCES journal_entries(org_id, id)
);
CREATE UNIQUE INDEX one_open_shift ON till_shifts (till_id) WHERE closed_at IS NULL;
CREATE TABLE till_sales (
  id          uuid NOT NULL, -- chosen by the till, so sending a sale twice records it once
  org_id      uuid NOT NULL REFERENCES organizations(id),
  shift_id    uuid NOT NULL,
  document_id uuid NOT NULL,
  payment_id  uuid NOT NULL REFERENCES payments(id),
  method      text NOT NULL CHECK (method IN ('cash','mpesa','card')),
  tendered    numeric(18,2),
  sold_at     timestamptz NOT NULL DEFAULT now(),
  sold_by     uuid NOT NULL REFERENCES users(id),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, shift_id) REFERENCES till_shifts(org_id, id),
  FOREIGN KEY (org_id, document_id) REFERENCES documents(org_id, id)
);
CREATE INDEX till_sales_shift ON till_sales (shift_id);

-- ---------------------------------------------------------------- accounts these post to by themselves
DO $$
DECLARE o uuid; a record; c text;
BEGIN
  FOR o IN SELECT id FROM organizations LOOP
    FOR a IN SELECT * FROM (VALUES ('1270','Staff Loans and Advances','asset','current','staff_loans'), ('4960','Gains and Losses on Assets Sold','income','other','asset_gain'),
                                   ('6085','Till Differences','expense','operating','till_difference')) v(code, name, type, subtype, key) LOOP
      c := a.code;
      WHILE EXISTS (SELECT 1 FROM accounts WHERE org_id = o AND code = c) LOOP c := c || '0'; END LOOP;
      INSERT INTO accounts (org_id, code, name, type, subtype, system_key) VALUES (o, c, a.name, a.type, a.subtype, a.key);
    END LOOP;
  END LOOP;
END $$;

-- ---------------------------------------------------------------- plans and subscriptions, run by the person who runs the server
CREATE TABLE plans (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name      text NOT NULL UNIQUE,
  about     text,
  price     numeric(18,2) NOT NULL CHECK (price >= 0),
  months    int NOT NULL CHECK (months IN (1, 3, 6, 12)),
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE billing_settings (
  one            boolean PRIMARY KEY DEFAULT true CHECK (one),
  is_on          boolean NOT NULL DEFAULT false,
  trial_days     int NOT NULL DEFAULT 30 CHECK (trial_days BETWEEN 0 AND 365),
  grace_days     int NOT NULL DEFAULT 7 CHECK (grace_days BETWEEN 0 AND 90),
  how_to_pay     text,
  -- The operator's own business in Hesabu. M-Pesa payments it receives with a customer's code extend that customer by themselves.
  billing_org_id uuid REFERENCES organizations(id)
);
INSERT INTO billing_settings DEFAULT VALUES;
CREATE TABLE subscriptions (
  org_id     uuid PRIMARY KEY REFERENCES organizations(id),
  code       text NOT NULL UNIQUE,
  plan_id    uuid REFERENCES plans(id),
  is_free    boolean NOT NULL DEFAULT false,
  ends_on    date,
  is_trial   boolean NOT NULL DEFAULT false,
  CHECK (is_free OR ends_on IS NOT NULL)
);
CREATE TABLE subscription_payments (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id    uuid NOT NULL REFERENCES organizations(id),
  plan      text NOT NULL,
  amount    numeric(18,2) NOT NULL CHECK (amount >= 0),
  reference text UNIQUE,
  paid_on   date NOT NULL,
  ends_on   date NOT NULL,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION new_code() RETURNS text LANGUAGE sql VOLATILE AS $$ SELECT 'HS' || upper(substr(translate(encode(sha256(gen_random_uuid()::text::bytea), 'base64'), '+/=oO0Il1', ''), 1, 6)) $$;
-- A new business starts its trial by itself, unless plans are off or the operator made it.
CREATE FUNCTION start_trial() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s billing_settings;
BEGIN
  SELECT * INTO s FROM billing_settings;
  IF s.is_on AND NOT EXISTS (SELECT 1 FROM users WHERE id = nullif(current_setting('app.user_id', true), '')::uuid AND is_operator) THEN
    INSERT INTO subscriptions (org_id, code, ends_on, is_trial) VALUES (NEW.id, new_code(), current_date + s.trial_days, true);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER start_trial AFTER INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION start_trial();
/* Extends from the day it runs out, or from today if that has passed. The same payment never counts twice. */
CREATE FUNCTION extend_subscription(org uuid, plan uuid, amount numeric, reference text, paid_on date) RETURNS date LANGUAGE plpgsql AS $$
DECLARE p plans; until date;
BEGIN
  SELECT * INTO p FROM plans WHERE id = plan;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose a plan.' USING ERRCODE = 'HB008'; END IF;
  SELECT (greatest(coalesce(ends_on, paid_on), paid_on) + make_interval(months => p.months))::date INTO until FROM subscriptions WHERE org_id = org FOR UPDATE;
  INSERT INTO subscription_payments (org_id, plan, amount, reference, paid_on, ends_on) VALUES (org, p.name, amount, reference, paid_on, until);
  UPDATE subscriptions SET plan_id = plan, ends_on = until, is_trial = false, is_free = false WHERE org_id = org;
  RETURN until;
END $$;
/* Called for each paybill payment. It does nothing unless the money came to the operator's own business, with a customer's code, and covers a plan. */
CREATE FUNCTION subscription_receipt(receiver uuid, ref text, paid numeric, trans text, paid_on date) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s subscriptions; p plans;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM billing_settings WHERE is_on AND billing_org_id = receiver) THEN RETURN false; END IF;
  SELECT * INTO s FROM subscriptions WHERE code = upper(regexp_replace(coalesce(ref, ''), '\s', '', 'g'));
  IF NOT FOUND OR EXISTS (SELECT 1 FROM subscription_payments WHERE reference = trans) THEN RETURN false; END IF;
  SELECT * INTO p FROM plans WHERE is_active AND price > 0 AND price <= paid ORDER BY (id = s.plan_id AND price = paid) DESC, price DESC LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM extend_subscription(s.org_id, p.id, paid, trans, paid_on);
  RETURN true;
END $$;

-- ---------------------------------------------------------------- terms, and keys for other software
ALTER TABLE users ADD COLUMN terms_at timestamptz;
CREATE TABLE api_keys (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  name       text NOT NULL,
  hash       text NOT NULL UNIQUE,
  hint       text NOT NULL,
  can        jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_on date,
  last_used  timestamptz
);
-- A key dies with the owner who made it: if they leave or stop being an owner, it stops working.
CREATE FUNCTION api_key(h text) RETURNS TABLE (id uuid, org_id uuid, user_id uuid, can jsonb) LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ UPDATE api_keys k SET last_used = now() FROM memberships m WHERE k.hash = h AND m.org_id = k.org_id AND m.user_id = k.created_by AND m.role = 'owner' AND (k.expires_on IS NULL OR k.expires_on >= current_date)
   RETURNING k.id, k.org_id, k.created_by, k.can $$;

-- ---------------------------------------------------------------- work done in the background
CREATE FUNCTION reminders_on() RETURNS TABLE (org_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT org_id, updated_by FROM reminder_settings WHERE is_active $$;
CREATE FUNCTION assets_due(through date) RETURNS TABLE (org_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT DISTINCT ON (a.org_id) a.org_id, a.created_by FROM assets a WHERE a.status = 'active' AND a.method <> 'none' AND a.starts <= through AND coalesce(a.done_through, '-infinity') < through
   AND a.opening + a.depreciated < a.cost - a.residual ORDER BY a.org_id, a.id $$;

-- ---------------------------------------------------------------- every business sees only its own
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['locations','approval_requests','reminder_settings','sms_settings','reminders_sent','staff_loans','assets','asset_depreciation','tills','till_shifts','till_sales','api_keys'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY own_org ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['reminder_settings','sms_settings','api_keys'] LOOP
    EXECUTE format('CREATE POLICY owner_add ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (is_owner())', t);
    EXECUTE format('CREATE POLICY owner_change ON %I AS RESTRICTIVE FOR UPDATE USING (is_owner())', t);
    EXECUTE format('CREATE POLICY owner_remove ON %I AS RESTRICTIVE FOR DELETE USING (is_owner())', t);
  END LOOP;
  CREATE POLICY pay_see    ON staff_loans AS RESTRICTIVE FOR SELECT USING (may('payroll', 'view'));
  CREATE POLICY pay_add    ON staff_loans AS RESTRICTIVE FOR INSERT WITH CHECK (may('payroll', 'edit'));
  CREATE POLICY pay_change ON staff_loans AS RESTRICTIVE FOR UPDATE USING (may('payroll', 'edit'));
  CREATE POLICY pay_remove ON staff_loans AS RESTRICTIVE FOR DELETE USING (may('payroll', 'edit'));
  -- A request about pay is as private as the pay itself. You always see your own.
  CREATE POLICY may_see ON approval_requests AS RESTRICTIVE FOR SELECT USING (may(area, 'view') OR requested_by = current_user_id());
  FOREACH t IN ARRAY ARRAY['plans','billing_settings','subscriptions','subscription_payments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY operator_only ON %I USING (is_operator()) WITH CHECK (is_operator())', t);
  END LOOP;
  CREATE POLICY anyone ON plans FOR SELECT USING (true);
  CREATE POLICY anyone ON billing_settings FOR SELECT USING (true);
  CREATE POLICY own_org ON subscriptions FOR SELECT USING (org_id = current_org());
  CREATE POLICY own_org ON subscription_payments FOR SELECT USING (org_id = current_org());
END $$;
GRANT SELECT, INSERT, UPDATE ON locations, approval_requests, reminder_settings, sms_settings, reminders_sent, tills, till_shifts, plans, billing_settings, subscriptions TO hesabu_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_loans, assets, api_keys TO hesabu_app;
GRANT DELETE ON sms_settings, plans TO hesabu_app;
GRANT SELECT, INSERT ON asset_depreciation, till_sales, subscription_payments TO hesabu_app;
REVOKE ALL ON FUNCTION start_trial(), subscription_receipt(uuid, text, numeric, text, date), api_key(text), reminders_on(), assets_due(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION subscription_receipt(uuid, text, numeric, text, date), api_key(text), reminders_on(), assets_due(date) TO hesabu_app;

-- The operator sees names, sizes and dates of businesses, and nothing of their books.
CREATE FUNCTION businesses() RETURNS TABLE (id uuid, name text, created_at timestamptz, owner text, email text, people int, last_used timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT o.id, o.name, o.created_at, u.name, u.email, (SELECT count(*)::int FROM memberships m WHERE m.org_id = o.id),
     (SELECT max(s.last_seen) FROM sessions s JOIN memberships m ON m.user_id = s.user_id WHERE m.org_id = o.id)
   FROM organizations o LEFT JOIN LATERAL (SELECT x.name, x.email FROM memberships m JOIN users x ON x.id = m.user_id WHERE m.org_id = o.id AND m.role = 'owner' ORDER BY x.created_at LIMIT 1) u ON true
   WHERE is_operator() $$;
REVOKE ALL ON FUNCTION businesses() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION businesses() TO hesabu_app;
