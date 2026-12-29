-- Hesabu, Phase 2: quotes, credit notes, refunds, email, recurring invoices, bank statements and reconciliation.

ALTER TABLE organizations
  ADD COLUMN email text, ADD COLUMN phone text, ADD COLUMN address text, ADD COLUMN payment_details text;

-- ---------------------------------------------------------------- quotes, credit notes, refunds
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'documents'::regclass AND contype = 'c'
           AND (pg_get_constraintdef(oid) LIKE '%kind%' OR pg_get_constraintdef(oid) LIKE '%status%') LOOP
    EXECUTE format('ALTER TABLE documents DROP CONSTRAINT %I', c.conname);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'payments'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%kind%' LOOP
    EXECUTE format('ALTER TABLE payments DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE documents
  ADD COLUMN source_id uuid,
  ADD FOREIGN KEY (org_id, source_id) REFERENCES documents (org_id, id),
  ADD CONSTRAINT documents_kind_check CHECK (kind IN ('invoice','bill','quote','credit_note')),
  -- Quotes never reach the ledger, so they have their own statuses and no journal entry.
  ADD CONSTRAINT documents_status_check CHECK (
    CASE WHEN kind = 'quote' THEN status IN ('draft','issued','accepted','declined') AND entry_id IS NULL AND (status = 'draft' OR number IS NOT NULL)
         ELSE status IN ('draft','posted','void') AND (status = 'draft' OR (number IS NOT NULL AND entry_id IS NOT NULL)) END);
CREATE UNIQUE INDEX one_invoice_per_quote ON documents (org_id, source_id) WHERE kind = 'invoice' AND source_id IS NOT NULL;
ALTER TABLE payments ADD CONSTRAINT payments_kind_check CHECK (kind IN ('received','made','refund'));

ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_source_type_check;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_source_type_check
  CHECK (source_type IN ('manual','invoice','bill','payment','expense','credit_note'));

-- Using a credit note against an invoice moves nothing in the ledger: both sides are Accounts Receivable.
CREATE TABLE credit_applications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  credit_id  uuid NOT NULL,
  invoice_id uuid NOT NULL,
  amount     numeric(18,2) NOT NULL CHECK (amount > 0),
  applied_on date NOT NULL,
  removed_on date CHECK (removed_on >= applied_on),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, credit_id)  REFERENCES documents (org_id, id),
  FOREIGN KEY (org_id, invoice_id) REFERENCES documents (org_id, id)
);
CREATE INDEX credit_applications_credit  ON credit_applications (org_id, credit_id);
CREATE INDEX credit_applications_invoice ON credit_applications (org_id, invoice_id);

CREATE TABLE email_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES organizations(id),
  document_id uuid NOT NULL,
  recipient   text NOT NULL,
  subject     text NOT NULL,
  error       text,
  sent_by     uuid NOT NULL REFERENCES users(id),
  at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------- recurring invoices
CREATE TABLE recurring_invoices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  name        text NOT NULL,
  contact_id  uuid NOT NULL,
  frequency   text NOT NULL CHECK (frequency IN ('weekly','monthly','quarterly','yearly')),
  start_date  date NOT NULL,
  end_date    date CHECK (end_date >= start_date),
  runs        int  NOT NULL DEFAULT 0,
  next_date   date NOT NULL,
  due_days    int  NOT NULL CHECK (due_days BETWEEN 0 AND 365),
  auto_post   boolean NOT NULL,
  auto_email  boolean NOT NULL,
  reference   text,
  notes       text,
  lines       jsonb NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  last_error  text,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (auto_post OR NOT auto_email),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX recurring_due ON recurring_invoices (next_date) WHERE is_active;

-- The scheduler has no signed-in user, so it needs to know which businesses have work due. This reveals only ids.
CREATE FUNCTION recurring_due_on(today date) RETURNS TABLE (org_id uuid, id uuid, created_by uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT r.org_id, r.id, r.created_by FROM recurring_invoices r WHERE r.is_active AND r.next_date <= today ORDER BY r.next_date $$;
REVOKE ALL ON FUNCTION recurring_due_on(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION recurring_due_on(date) TO hesabu_app;

-- ---------------------------------------------------------------- bank statements and reconciliation
ALTER TABLE journal_lines ADD UNIQUE (org_id, id);

CREATE TABLE bank_imports (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  account_id uuid NOT NULL,
  filename   text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, account_id) REFERENCES accounts (org_id, id)
);

-- What the bank says happened. Money in is positive, money out is negative.
CREATE TABLE bank_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL,
  account_id  uuid NOT NULL,
  import_id   uuid NOT NULL,
  line_date   date NOT NULL,
  position    int  NOT NULL,
  description text NOT NULL,
  reference   text,
  amount      numeric(18,2) NOT NULL CHECK (amount <> 0),
  fingerprint text NOT NULL,
  is_ignored  boolean NOT NULL DEFAULT false,
  UNIQUE (org_id, id),
  UNIQUE (org_id, account_id, fingerprint),
  FOREIGN KEY (org_id, account_id) REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, import_id)  REFERENCES bank_imports (org_id, id)
);
CREATE INDEX bank_lines_list ON bank_lines (org_id, account_id, line_date);

-- Ledger lines the bank has confirmed. bank_line_id is empty when ticked off by hand, such as an opening balance.
CREATE TABLE bank_cleared (
  journal_line_id bigint PRIMARY KEY,
  org_id          uuid NOT NULL,
  bank_line_id    uuid,
  cleared_on      date NOT NULL,
  created_by      uuid NOT NULL REFERENCES users(id),
  FOREIGN KEY (org_id, journal_line_id) REFERENCES journal_lines (org_id, id),
  FOREIGN KEY (org_id, bank_line_id)    REFERENCES bank_lines (org_id, id)
);
CREATE INDEX bank_cleared_line ON bank_cleared (org_id, bank_line_id);

CREATE TABLE reconciliations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  account_id uuid NOT NULL,
  end_date   date NOT NULL,
  balance    numeric(18,2) NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, account_id, end_date),
  FOREIGN KEY (org_id, account_id) REFERENCES accounts (org_id, id)
);

-- Nothing confirmed inside a reconciled period can change until that reconciliation is undone.
CREATE FUNCTION guard_cleared() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c bank_cleared; acct uuid; done date;
BEGIN
  IF TG_OP = 'DELETE' THEN c := OLD; ELSE c := NEW; END IF;
  SELECT account_id INTO acct FROM journal_lines WHERE id = c.journal_line_id;
  SELECT max(end_date) INTO done FROM reconciliations WHERE account_id = acct;
  IF done IS NOT NULL AND c.cleared_on <= done THEN
    RAISE EXCEPTION 'This account is reconciled up to %. Undo that reconciliation first.', done USING ERRCODE = 'HB004';
  END IF;
  RETURN c;
END $$;
CREATE TRIGGER guard_cleared BEFORE INSERT OR DELETE ON bank_cleared FOR EACH ROW EXECUTE FUNCTION guard_cleared();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit_applications','email_log','recurring_invoices','bank_imports','bank_lines','bank_cleared','reconciliations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY own_org ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT         ON email_log TO hesabu_app;
GRANT SELECT, INSERT, UPDATE ON credit_applications TO hesabu_app;
GRANT SELECT, INSERT, DELETE ON bank_imports, bank_cleared, reconciliations TO hesabu_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON recurring_invoices, bank_lines TO hesabu_app;
