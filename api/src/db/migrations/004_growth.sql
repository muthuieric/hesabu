-- Hesabu, Phase 4: stock, projects, budgets, foreign currencies, attachments and receipt reading.

-- ---------------------------------------------------------------- accounts
DO $$
DECLARE o record; a record; c text; old uuid;
BEGIN
  FOR o IN SELECT id FROM organizations LOOP
    -- The starter "Inventory" account becomes the stock account if nobody has used it. Otherwise a new one is added,
    -- because stock must equal its account exactly and older entries would break that.
    SELECT id INTO old FROM accounts x WHERE x.org_id = o.id AND x.code = '1300' AND x.type = 'asset' AND x.system_key IS NULL
      AND NOT EXISTS (SELECT 1 FROM journal_lines l WHERE l.account_id = x.id) AND NOT EXISTS (SELECT 1 FROM document_lines l WHERE l.account_id = x.id);
    IF old IS NOT NULL THEN UPDATE accounts SET system_key = 'stock', is_active = true WHERE id = old; END IF;
    FOR a IN SELECT * FROM (VALUES
      ('1310','Stock on Hand','asset','current','stock'),
      ('4950','Exchange Gains and Losses','income','other','fx'),
      ('5100','Stock Adjustments','expense','cost-of-sales','stock_adjust')) AS v(code, name, type, subtype, key) LOOP
      CONTINUE WHEN a.key = 'stock' AND old IS NOT NULL;
      c := a.code;
      WHILE EXISTS (SELECT 1 FROM accounts WHERE org_id = o.id AND code = c) LOOP c := c || '-S'; END LOOP;
      INSERT INTO accounts (org_id, code, name, type, subtype, system_key) VALUES (o.id, c, a.name, a.type, a.subtype, a.key);
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_source_type_check;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_source_type_check
  CHECK (source_type IN ('manual','invoice','bill','payment','expense','credit_note','payroll','stock'));

-- ---------------------------------------------------------------- projects
CREATE TABLE projects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  name       text NOT NULL,
  contact_id uuid,
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id), UNIQUE (org_id, name),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
ALTER TABLE journal_lines ADD COLUMN project_id uuid, ADD FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id);
CREATE INDEX journal_lines_project ON journal_lines (org_id, project_id) WHERE project_id IS NOT NULL;
ALTER TABLE documents     ADD COLUMN project_id uuid, ADD FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id);
ALTER TABLE expenses      ADD COLUMN project_id uuid, ADD FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id);

-- ---------------------------------------------------------------- budgets
CREATE TABLE budgets (
  org_id     uuid NOT NULL REFERENCES organizations(id),
  account_id uuid NOT NULL,
  month      date NOT NULL CHECK (extract(day FROM month) = 1),
  amount     numeric(18,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (org_id, account_id, month),
  FOREIGN KEY (org_id, account_id) REFERENCES accounts (org_id, id)
);

-- ---------------------------------------------------------------- foreign currencies
-- total and amount_paid are in the document's own currency. The base_ columns hold the same in the business's currency,
-- which is what the ledger uses. fx_rate is how much of the business's currency one unit is worth.
ALTER TABLE documents
  ADD COLUMN currency   char(3),
  ADD COLUMN fx_rate    numeric(18,6) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  ADD COLUMN base_total numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN base_paid  numeric(18,2) NOT NULL DEFAULT 0;
ALTER TABLE document_lines ADD COLUMN base_net numeric(18,2) NOT NULL DEFAULT 0, ADD COLUMN base_tax numeric(18,2) NOT NULL DEFAULT 0;
ALTER TABLE payment_allocations ADD COLUMN base_amount numeric(18,2);
ALTER TABLE credit_applications ADD COLUMN base_amount numeric(18,2);
ALTER TABLE payments ADD COLUMN currency char(3), ADD COLUMN fx_rate numeric(18,6) NOT NULL DEFAULT 1 CHECK (fx_rate > 0);

ALTER TABLE documents DISABLE TRIGGER guard_document;
ALTER TABLE document_lines DISABLE TRIGGER guard_document_line;
UPDATE documents d SET currency = o.currency, base_total = d.total, base_paid = d.amount_paid FROM organizations o WHERE o.id = d.org_id;
UPDATE document_lines SET base_net = net, base_tax = tax;
UPDATE payment_allocations SET base_amount = amount;
UPDATE credit_applications SET base_amount = amount;
UPDATE payments p SET currency = o.currency FROM organizations o WHERE o.id = p.org_id;
ALTER TABLE documents ENABLE TRIGGER guard_document;
ALTER TABLE document_lines ENABLE TRIGGER guard_document_line;

ALTER TABLE documents ALTER COLUMN currency SET NOT NULL, ADD CONSTRAINT base_paid_within_total CHECK (base_paid >= 0 AND base_paid <= base_total);
ALTER TABLE payments ALTER COLUMN currency SET NOT NULL;
ALTER TABLE payment_allocations ALTER COLUMN base_amount SET NOT NULL, ADD CHECK (base_amount >= 0);
ALTER TABLE credit_applications ALTER COLUMN base_amount SET NOT NULL, ADD CHECK (base_amount >= 0);

CREATE OR REPLACE FUNCTION guard_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'draft' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' OR OLD.status = 'void' OR NEW.status = 'draft'
     OR (to_jsonb(NEW) - 'status' - 'amount_paid' - 'base_paid') <> (to_jsonb(OLD) - 'status' - 'amount_paid' - 'base_paid') THEN
    RAISE EXCEPTION 'A posted document cannot be changed. Void it and create a new one.' USING ERRCODE = 'HB002';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- products and stock
CREATE TABLE items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  sku                text NOT NULL,
  name               text NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('stock','service')),
  sale_price         numeric(18,4) NOT NULL DEFAULT 0 CHECK (sale_price >= 0),
  purchase_price     numeric(18,4) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  income_account_id  uuid NOT NULL,
  expense_account_id uuid NOT NULL,
  tax_rate_id        uuid,
  reorder_level      numeric(18,4) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  is_active          boolean NOT NULL DEFAULT true,
  -- Kept up to date by the trigger below, and only by it.
  quantity           numeric(18,4) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  value              numeric(18,2) NOT NULL DEFAULT 0 CHECK (value >= 0),
  UNIQUE (org_id, id), UNIQUE (org_id, sku),
  CHECK (quantity <> 0 OR value = 0),
  FOREIGN KEY (org_id, income_account_id)  REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, expense_account_id) REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, tax_rate_id)        REFERENCES tax_rates (org_id, id)
);
ALTER TABLE document_lines ADD COLUMN item_id uuid, ADD FOREIGN KEY (org_id, item_id) REFERENCES items (org_id, id);

CREATE TABLE stock_moves (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES organizations(id),
  item_id     uuid NOT NULL,
  move_date   date NOT NULL,
  quantity    numeric(18,4) NOT NULL,
  value       numeric(18,2) NOT NULL,
  note        text NOT NULL,
  document_id uuid,
  entry_id    uuid,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (quantity <> 0 OR value <> 0),
  FOREIGN KEY (org_id, item_id)     REFERENCES items (org_id, id),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id),
  FOREIGN KEY (org_id, entry_id)    REFERENCES journal_entries (org_id, id)
);
CREATE INDEX stock_moves_item ON stock_moves (org_id, item_id, move_date);
CREATE INDEX stock_moves_doc  ON stock_moves (org_id, document_id);

CREATE FUNCTION apply_stock_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.stock_move', '1', true);
  UPDATE items SET quantity = quantity + NEW.quantity, value = value + NEW.value WHERE id = NEW.item_id;
  PERFORM set_config('app.stock_move', '', true);
  RETURN NULL;
END $$;
CREATE TRIGGER apply_stock_move AFTER INSERT ON stock_moves FOR EACH ROW EXECUTE FUNCTION apply_stock_move();
CREATE FUNCTION guard_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.quantity <> 0 OR NEW.value <> 0 THEN RAISE EXCEPTION 'Stock changes only through stock movements.' USING ERRCODE = 'HB005'; END IF;
  ELSIF (NEW.quantity, NEW.value) IS DISTINCT FROM (OLD.quantity, OLD.value) AND coalesce(current_setting('app.stock_move', true), '') <> '1' THEN
    RAISE EXCEPTION 'Stock changes only through stock movements.' USING ERRCODE = 'HB005';
  ELSIF NEW.kind <> OLD.kind AND EXISTS (SELECT 1 FROM stock_moves WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION 'This product has stock history, so its type is fixed.' USING ERRCODE = 'HB005';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_item BEFORE INSERT OR UPDATE ON items FOR EACH ROW EXECUTE FUNCTION guard_item();

-- ---------------------------------------------------------------- attachments and receipt reading
CREATE TABLE attachments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  filename    text NOT NULL,
  mime        text NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp','application/pdf')),
  size        int  NOT NULL,
  data        bytea NOT NULL,
  document_id uuid,
  expense_id  uuid,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id) ON DELETE CASCADE
);
CREATE INDEX attachments_doc ON attachments (org_id, document_id);
CREATE INDEX attachments_exp ON attachments (org_id, expense_id);
ALTER TABLE expenses ADD UNIQUE (org_id, id);
ALTER TABLE attachments ADD FOREIGN KEY (org_id, expense_id) REFERENCES expenses (org_id, id);
ALTER TABLE organizations ADD COLUMN ai_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE ai_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id     uuid NOT NULL REFERENCES organizations(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  input_tokens int, output_tokens int,
  at         timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['projects','budgets','items','stock_moves','attachments','ai_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY own_org ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE         ON projects, items TO hesabu_app;
GRANT SELECT, INSERT                 ON stock_moves, ai_log TO hesabu_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON budgets, attachments TO hesabu_app;
