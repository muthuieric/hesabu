-- Hesabu, Phase 1 schema.
-- Three rules are enforced here, in the database, so no application bug can break them:
--   1. Every journal entry balances.
--   2. Journal entries are never edited or deleted, only reversed.
--   3. A business can only see its own rows (row-level security).

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  name          text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE organizations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL,
  tax_pin            text,
  currency           char(3) NOT NULL DEFAULT 'KES',
  fiscal_start_month int  NOT NULL DEFAULT 1 CHECK (fiscal_start_month BETWEEN 1 AND 12),
  lock_date          date,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  org_id     uuid NOT NULL REFERENCES organizations(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  role       text NOT NULL CHECK (role IN ('owner','accountant','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE counters (
  org_id uuid NOT NULL REFERENCES organizations(id),
  name   text NOT NULL,
  value  int  NOT NULL,
  PRIMARY KEY (org_id, name)
);

CREATE TABLE accounts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  code       text NOT NULL,
  name       text NOT NULL,
  type       text NOT NULL CHECK (type IN ('asset','liability','equity','income','expense')),
  subtype    text NOT NULL,
  system_key text,
  is_active  boolean NOT NULL DEFAULT true,
  UNIQUE (org_id, id),
  UNIQUE (org_id, code),
  UNIQUE (org_id, system_key)
);

CREATE TABLE tax_rates (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id    uuid NOT NULL REFERENCES organizations(id),
  name      text NOT NULL,
  rate      numeric(7,4) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (org_id, id),
  UNIQUE (org_id, name)
);

CREATE TABLE contacts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  kind       text NOT NULL CHECK (kind IN ('customer','supplier')),
  name       text NOT NULL,
  email      text,
  phone      text,
  tax_pin    text,
  address    text,
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);

-- ---------------------------------------------------------------- ledger
CREATE TABLE journal_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  entry_no    int  NOT NULL,
  entry_date  date NOT NULL,
  memo        text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('manual','invoice','bill','payment','expense')),
  source_id   uuid,
  reversal_of uuid,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  tx          xid8 NOT NULL DEFAULT pg_current_xact_id(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, entry_no),
  UNIQUE (org_id, reversal_of),
  FOREIGN KEY (org_id, reversal_of) REFERENCES journal_entries (org_id, id)
);
CREATE INDEX journal_entries_date ON journal_entries (org_id, entry_date);

CREATE TABLE journal_lines (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      uuid NOT NULL,
  entry_id    uuid NOT NULL,
  line_no     int  NOT NULL,
  account_id  uuid NOT NULL,
  contact_id  uuid,
  description text,
  debit       numeric(18,2) NOT NULL DEFAULT 0 CHECK (debit  >= 0),
  credit      numeric(18,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  CHECK ((debit = 0) <> (credit = 0)),
  UNIQUE (entry_id, line_no),
  FOREIGN KEY (org_id, entry_id)   REFERENCES journal_entries (org_id, id),
  FOREIGN KEY (org_id, account_id) REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX journal_lines_account ON journal_lines (org_id, account_id);

CREATE FUNCTION entry_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE locked date;
BEGIN
  NEW.tx := pg_current_xact_id();
  SELECT lock_date INTO locked FROM organizations WHERE id = NEW.org_id;
  IF locked IS NOT NULL AND NEW.entry_date <= locked THEN
    RAISE EXCEPTION 'The books are closed up to %. Use a later date.', locked USING ERRCODE = 'HB001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER entry_before_insert BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION entry_before_insert();

-- Lines may only be added in the same transaction that created the entry.
CREATE FUNCTION line_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.id = NEW.entry_id AND e.tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'Posted journal entries cannot be changed.' USING ERRCODE = 'HB002';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER line_before_insert BEFORE INSERT ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION line_before_insert();

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Posted journal entries cannot be changed.' USING ERRCODE = 'HB002';
END $$;
CREATE TRIGGER entries_immutable BEFORE UPDATE OR DELETE ON journal_entries FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER lines_immutable   BEFORE UPDATE OR DELETE ON journal_lines   FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Checked at COMMIT, once all the lines are in.
CREATE FUNCTION check_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE eid uuid; d numeric; c numeric; n int;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN eid := NEW.id; ELSE eid := NEW.entry_id; END IF;
  SELECT coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) INTO d, c, n FROM journal_lines WHERE entry_id = eid;
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'Journal entry does not balance: debits %, credits %.', d, c USING ERRCODE = 'HB003';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER entry_balanced AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_balanced();
CREATE CONSTRAINT TRIGGER line_balanced AFTER INSERT ON journal_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_balanced();

-- ---------------------------------------------------------------- invoices and bills
CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  kind        text NOT NULL CHECK (kind IN ('invoice','bill')),
  number      text,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','void')),
  contact_id  uuid NOT NULL,
  issue_date  date NOT NULL,
  due_date    date NOT NULL,
  reference   text,
  notes       text,
  subtotal    numeric(18,2) NOT NULL DEFAULT 0,
  tax_total   numeric(18,2) NOT NULL DEFAULT 0,
  total       numeric(18,2) NOT NULL DEFAULT 0,
  amount_paid numeric(18,2) NOT NULL DEFAULT 0,
  entry_id    uuid,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, kind, number),
  CHECK (due_date >= issue_date),
  CHECK (total = subtotal + tax_total),
  CHECK (amount_paid >= 0 AND amount_paid <= total),
  CHECK (status = 'draft' OR (number IS NOT NULL AND entry_id IS NOT NULL)),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, entry_id)   REFERENCES journal_entries (org_id, id)
);
CREATE INDEX documents_list ON documents (org_id, kind, issue_date DESC);

CREATE TABLE document_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL,
  document_id uuid NOT NULL,
  line_no     int  NOT NULL,
  description text NOT NULL,
  quantity    numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price  numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  account_id  uuid NOT NULL,
  tax_rate_id uuid,
  tax_rate    numeric(7,4) NOT NULL DEFAULT 0,
  net         numeric(18,2) NOT NULL,
  tax         numeric(18,2) NOT NULL,
  UNIQUE (document_id, line_no),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, account_id)  REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, tax_rate_id) REFERENCES tax_rates (org_id, id)
);

CREATE FUNCTION guard_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'draft' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' OR OLD.status = 'void' OR NEW.status = 'draft'
     OR (to_jsonb(NEW) - 'status' - 'amount_paid') <> (to_jsonb(OLD) - 'status' - 'amount_paid') THEN
    RAISE EXCEPTION 'A posted document cannot be changed. Void it and create a new one.' USING ERRCODE = 'HB002';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_document BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION guard_document();

CREATE FUNCTION guard_document_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE did uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN did := OLD.document_id; ELSE did := NEW.document_id; END IF;
  IF EXISTS (SELECT 1 FROM documents WHERE id = did AND status <> 'draft') THEN
    RAISE EXCEPTION 'A posted document cannot be changed. Void it and create a new one.' USING ERRCODE = 'HB002';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_document_line BEFORE INSERT OR UPDATE OR DELETE ON document_lines
  FOR EACH ROW EXECUTE FUNCTION guard_document_line();

-- ---------------------------------------------------------------- payments and expenses
CREATE TABLE payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  kind         text NOT NULL CHECK (kind IN ('received','made')),
  number       text NOT NULL,
  status       text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','void')),
  contact_id   uuid NOT NULL,
  payment_date date NOT NULL,
  account_id   uuid NOT NULL,
  method       text NOT NULL CHECK (method IN ('mpesa','bank','cash','cheque','card')),
  reference    text,
  amount       numeric(18,2) NOT NULL CHECK (amount > 0),
  entry_id     uuid NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, kind, number),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, account_id) REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, entry_id)   REFERENCES journal_entries (org_id, id)
);

CREATE TABLE payment_allocations (
  org_id      uuid NOT NULL,
  payment_id  uuid NOT NULL,
  document_id uuid NOT NULL,
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (payment_id, document_id),
  FOREIGN KEY (org_id, payment_id)  REFERENCES payments (org_id, id),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id)
);
CREATE INDEX payment_allocations_doc ON payment_allocations (org_id, document_id);

CREATE TABLE expenses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  number          text NOT NULL,
  status          text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','void')),
  expense_date    date NOT NULL,
  payee           text NOT NULL,
  description     text,
  reference       text,
  paid_from_id    uuid NOT NULL,
  account_id      uuid NOT NULL,
  tax_rate_id     uuid,
  net             numeric(18,2) NOT NULL,
  tax             numeric(18,2) NOT NULL,
  total           numeric(18,2) NOT NULL CHECK (total > 0),
  entry_id        uuid NOT NULL,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, number),
  CHECK (total = net + tax),
  FOREIGN KEY (org_id, paid_from_id) REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, account_id)   REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, tax_rate_id)  REFERENCES tax_rates (org_id, id),
  FOREIGN KEY (org_id, entry_id)     REFERENCES journal_entries (org_id, id)
);

CREATE TABLE audit_log (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id    uuid NOT NULL REFERENCES organizations(id),
  user_id   uuid NOT NULL REFERENCES users(id),
  action    text NOT NULL,
  entity    text NOT NULL,
  entity_id uuid,
  details   jsonb,
  at        timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- separation of businesses
CREATE FUNCTION current_org()  RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.org_id',  true), '')::uuid $$;
CREATE FUNCTION current_user_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['counters','accounts','tax_rates','contacts','journal_entries','journal_lines','documents',
                           'document_lines','payments','payment_allocations','expenses','audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY own_org ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
  END LOOP;
END $$;

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY see_own  ON memberships FOR SELECT USING (user_id = current_user_id() OR org_id = current_org());
CREATE POLICY edit_org ON memberships USING (org_id = current_org()) WITH CHECK (org_id = current_org());

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY see_own  ON organizations FOR SELECT USING (
  id = current_org() OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = organizations.id AND m.user_id = current_user_id()));
CREATE POLICY edit_org ON organizations USING (id = current_org()) WITH CHECK (id = current_org());

-- The API connects as hesabu_app, which owns nothing and cannot bypass the rules above.
GRANT USAGE ON SCHEMA public TO hesabu_app;
GRANT SELECT, INSERT, UPDATE         ON users, organizations, counters, accounts, tax_rates, contacts, payments, expenses TO hesabu_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions, memberships, documents, document_lines TO hesabu_app;
GRANT SELECT, INSERT                 ON journal_entries, journal_lines, payment_allocations, audit_log TO hesabu_app;
