-- Hesabu, Phase 3: payroll, withholding tax, live M-Pesa payments and KRA eTIMS.

-- ---------------------------------------------------------------- accounts the new features post to
DO $$
DECLARE o record; a record; c text;
BEGIN
  FOR o IN SELECT id FROM organizations LOOP
    FOR a IN SELECT * FROM (VALUES
      ('1250','Income Tax Withheld by Customers','asset','current','wht_credit'),
      ('1260','VAT Withheld by Customers','asset','current','vat_wh_credit'),
      ('2210','PAYE Payable','liability','current','paye'),
      ('2220','NSSF Payable','liability','current','nssf'),
      ('2230','SHIF Payable','liability','current','shif'),
      ('2240','Housing Levy Payable','liability','current','ahl'),
      ('2250','NITA Levy Payable','liability','current','nita'),
      ('2260','Pension and Other Deductions Payable','liability','current','payroll_other'),
      ('2270','Net Wages Payable','liability','current','wages'),
      ('2300','Withholding Tax Payable','liability','current','wht_payable'),
      ('2310','Withheld VAT Payable','liability','current','vat_wh_payable'),
      ('6015','Employer Payroll Costs','expense','operating','payroll_cost')) AS v(code, name, type, subtype, key) LOOP
      c := a.code;
      -- Somebody may already use the code for an account of their own.
      WHILE EXISTS (SELECT 1 FROM accounts WHERE org_id = o.id AND code = c) LOOP c := c || '-T'; END LOOP;
      INSERT INTO accounts (org_id, code, name, type, subtype, system_key) VALUES (o.id, c, a.name, a.type, a.subtype, a.key);
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_source_type_check;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_source_type_check
  CHECK (source_type IN ('manual','invoice','bill','payment','expense','credit_note','payroll'));

-- ---------------------------------------------------------------- withholding tax
-- amount is the cash that moved. What the payment settles is amount + wht + vat_withheld.
ALTER TABLE payments
  ADD COLUMN wht          numeric(18,2) NOT NULL DEFAULT 0 CHECK (wht >= 0),
  ADD COLUMN vat_withheld numeric(18,2) NOT NULL DEFAULT 0 CHECK (vat_withheld >= 0),
  ADD CONSTRAINT refunds_have_no_withholding CHECK (kind <> 'refund' OR (wht = 0 AND vat_withheld = 0));

-- ---------------------------------------------------------------- payroll
CREATE TABLE employees (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id),
  staff_no          text NOT NULL,
  name              text NOT NULL,
  id_number         text,
  kra_pin           text,
  nssf_no           text,
  sha_no            text,
  job_title         text,
  start_date        date NOT NULL,
  end_date          date CHECK (end_date >= start_date),
  basic             numeric(18,2) NOT NULL CHECK (basic >= 0),
  personal_relief   boolean NOT NULL DEFAULT true,
  pays_nssf         boolean NOT NULL DEFAULT true,
  insurance_premium numeric(18,2) NOT NULL DEFAULT 0 CHECK (insurance_premium >= 0),
  pay_method        text NOT NULL DEFAULT 'bank' CHECK (pay_method IN ('bank','mpesa','cash')),
  pay_details       text,
  items             jsonb NOT NULL DEFAULT '[]',
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, staff_no)
);

CREATE TABLE payroll_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  period          date NOT NULL CHECK (extract(day FROM period) = 1),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','void')),
  wage_account_id uuid NOT NULL,
  entry_id        uuid,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CHECK (status = 'draft' OR entry_id IS NOT NULL),
  FOREIGN KEY (org_id, wage_account_id) REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, entry_id)        REFERENCES journal_entries (org_id, id)
);
CREATE UNIQUE INDEX one_run_per_month ON payroll_runs (org_id, period) WHERE status <> 'void';

CREATE TABLE payslips (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL,
  run_id      uuid NOT NULL,
  employee_id uuid NOT NULL,
  -- A copy of the details used, so an old payslip never changes when the employee's record does.
  employee    jsonb NOT NULL,
  basic       numeric(18,2) NOT NULL CHECK (basic >= 0),
  items       jsonb NOT NULL,
  gross numeric(18,2) NOT NULL, nssf numeric(18,2) NOT NULL, shif numeric(18,2) NOT NULL, ahl numeric(18,2) NOT NULL, pension numeric(18,2) NOT NULL,
  taxable numeric(18,2) NOT NULL, tax numeric(18,2) NOT NULL, relief numeric(18,2) NOT NULL, paye numeric(18,2) NOT NULL,
  deductions numeric(18,2) NOT NULL, reimbursed numeric(18,2) NOT NULL, net numeric(18,2) NOT NULL CHECK (net >= 0),
  employer_nssf numeric(18,2) NOT NULL, employer_ahl numeric(18,2) NOT NULL, nita numeric(18,2) NOT NULL,
  UNIQUE (run_id, employee_id),
  CHECK (net = gross + reimbursed - nssf - shif - ahl - pension - paye - deductions),
  FOREIGN KEY (org_id, run_id)      REFERENCES payroll_runs (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id)
);
CREATE FUNCTION guard_payslip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN rid := OLD.run_id; ELSE rid := NEW.run_id; END IF;
  IF EXISTS (SELECT 1 FROM payroll_runs WHERE id = rid AND status <> 'draft') THEN
    RAISE EXCEPTION 'A posted payroll cannot be changed. Void it and run it again.' USING ERRCODE = 'HB002';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_payslip BEFORE INSERT OR UPDATE OR DELETE ON payslips FOR EACH ROW EXECUTE FUNCTION guard_payslip();
CREATE FUNCTION guard_payroll_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (TG_OP = 'DELETE' OR OLD.status = 'void' OR NEW.status <> 'void' OR (to_jsonb(NEW) - 'status') <> (to_jsonb(OLD) - 'status')) THEN
    RAISE EXCEPTION 'A posted payroll cannot be changed. Void it and run it again.' USING ERRCODE = 'HB002';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_payroll_run BEFORE UPDATE OR DELETE ON payroll_runs FOR EACH ROW EXECUTE FUNCTION guard_payroll_run();

-- ---------------------------------------------------------------- M-Pesa (Safaricom Daraja). Secrets are stored encrypted.
CREATE TABLE mpesa_settings (
  org_id          uuid PRIMARY KEY REFERENCES organizations(id),
  environment     text NOT NULL CHECK (environment IN ('sandbox','production')),
  kind            text NOT NULL CHECK (kind IN ('paybill','till')),
  shortcode       text NOT NULL,
  till            text,
  account_id      uuid NOT NULL,
  consumer_key    text NOT NULL,
  consumer_secret text NOT NULL,
  passkey         text NOT NULL,
  hook_token      text NOT NULL,
  hook_hash       text NOT NULL UNIQUE,
  registered_at   timestamptz,
  updated_by      uuid NOT NULL REFERENCES users(id),
  CHECK (kind = 'paybill' OR till IS NOT NULL),
  FOREIGN KEY (org_id, account_id) REFERENCES accounts (org_id, id)
);

-- Money Safaricom says arrived. It enters the ledger only once it is set against an invoice.
CREATE TABLE mpesa_receipts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  trans_id    text NOT NULL,
  received_on date NOT NULL,
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  reference   text,
  payer       text,
  payment_id  uuid,
  is_dismissed boolean NOT NULL DEFAULT false,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, trans_id),
  FOREIGN KEY (org_id, payment_id) REFERENCES payments (org_id, id)
);

CREATE TABLE mpesa_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  document_id uuid NOT NULL,
  phone       text NOT NULL,
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  checkout_id text UNIQUE,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  detail      text,
  claimed     text,
  receipt_id  uuid UNIQUE,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id),
  FOREIGN KEY (org_id, receipt_id)  REFERENCES mpesa_receipts (org_id, id)
);
CREATE INDEX mpesa_requests_doc ON mpesa_requests (org_id, document_id);

-- ---------------------------------------------------------------- KRA eTIMS (OSCU)
ALTER TABLE tax_rates ADD COLUMN etims_type char(1) CHECK (etims_type IN ('A','B','C','D','E'));
UPDATE tax_rates SET etims_type = CASE WHEN rate = 16 THEN 'B' WHEN rate = 8 THEN 'E' WHEN rate = 0 AND name ILIKE '%zero%' THEN 'C' WHEN rate = 0 AND name ILIKE '%exempt%' THEN 'A' END;
ALTER TABLE accounts ADD COLUMN etims_class text CHECK (etims_class ~ '^\d{8,10}$');

CREATE TABLE etims_settings (
  org_id        uuid PRIMARY KEY REFERENCES organizations(id),
  environment   text NOT NULL CHECK (environment IN ('sandbox','production')),
  tin           text NOT NULL,
  branch        text NOT NULL,
  device_serial text NOT NULL,
  cmc_key       text NOT NULL,
  scu_id        text,
  -- KRA's own sample puts the VAT-inclusive amount in the "taxable amount" fields. Some integrations send it without VAT.
  taxable_includes_vat boolean NOT NULL DEFAULT true,
  is_active     boolean NOT NULL DEFAULT false,
  updated_by    uuid NOT NULL REFERENCES users(id)
);

-- KRA only accepts items it already knows. One is registered for each income account and tax type.
CREATE TABLE etims_items (
  org_id      uuid NOT NULL REFERENCES organizations(id),
  environment text NOT NULL,
  account_id  uuid NOT NULL,
  tax_type    char(1) NOT NULL,
  class_code  text NOT NULL,
  item_code   text NOT NULL,
  registered  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (org_id, environment, account_id, tax_type),
  FOREIGN KEY (org_id, account_id) REFERENCES accounts (org_id, id)
);

-- Written in the same transaction that posts the document, then sent in the background, in number order.
CREATE TABLE etims_submissions (
  document_id uuid PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES organizations(id),
  environment text NOT NULL,
  invoice_no  int  NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','rejected','accepted')),
  attempts    int  NOT NULL DEFAULT 0,
  next_try    timestamptz NOT NULL DEFAULT now(),
  error       text,
  request     jsonb,
  receipt_no  text,
  internal_data text,
  signature   text,
  signed_at   text,
  scu_id      text,
  qr_url      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, environment, invoice_no),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id)
);
CREATE INDEX etims_waiting ON etims_submissions (next_try) WHERE status = 'queued';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['employees','payroll_runs','payslips','mpesa_settings','mpesa_receipts','mpesa_requests','etims_settings','etims_items','etims_submissions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY own_org ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE         ON employees, mpesa_settings, mpesa_receipts, mpesa_requests, etims_settings, etims_items, etims_submissions TO hesabu_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON payroll_runs, payslips TO hesabu_app;

-- Background work and callbacks have no signed-in user. These reveal only which business to work for.
CREATE FUNCTION etims_due() RETURNS TABLE (org_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT DISTINCT s.org_id, e.updated_by FROM etims_submissions s JOIN etims_settings e ON e.org_id = s.org_id WHERE s.status = 'queued' AND s.next_try <= now() $$;
CREATE FUNCTION mpesa_due() RETURNS TABLE (org_id uuid, id uuid, created_by uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT r.org_id, r.id, r.created_by FROM mpesa_requests r WHERE r.status = 'pending' AND r.created_at < now() - interval '45 seconds' $$;
CREATE FUNCTION mpesa_hook(hash text) RETURNS TABLE (org_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT m.org_id, m.updated_by FROM mpesa_settings m WHERE m.hook_hash = hash $$;
REVOKE ALL ON FUNCTION etims_due(), mpesa_due(), mpesa_hook(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION etims_due(), mpesa_due(), mpesa_hook(text) TO hesabu_app;
