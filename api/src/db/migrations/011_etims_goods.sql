-- KRA eTIMS for businesses that sell goods: products registered as goods, every stock movement, what is left, and confirming purchases.
ALTER TABLE etims_settings ADD COLUMN sends_stock boolean NOT NULL DEFAULT false, ADD COLUMN sends_purchases boolean NOT NULL DEFAULT false;
-- Empty means the class of the income account it is sold through.
ALTER TABLE items ADD COLUMN etims_class text CHECK (etims_class ~ '^\d{8,10}$');

-- A product as KRA knows it. "balance" is the last quantity KRA was told is left.
CREATE TABLE etims_products (
  org_id      uuid NOT NULL REFERENCES organizations(id),
  environment text NOT NULL,
  item_id     uuid NOT NULL,
  item_code   text NOT NULL,
  class_code  text NOT NULL,
  tax_type    char(1) NOT NULL,
  name        text NOT NULL,
  registered  boolean NOT NULL DEFAULT false,
  balance     numeric(18,2),
  next_try    timestamptz NOT NULL DEFAULT now(),
  error       text,
  PRIMARY KEY (org_id, environment, item_id),
  FOREIGN KEY (org_id, item_id) REFERENCES items (org_id, id)
);

-- Goods that came in or went out, written in the same transaction as the movement itself and sent in the background.
CREATE TABLE etims_stock (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES organizations(id),
  environment text NOT NULL,
  type        text NOT NULL CHECK (type IN ('01','02','03','04','05','06','11','12','13','14','15','16')),
  happened_on date NOT NULL,
  note        text NOT NULL,
  document_id uuid,
  -- Given just before it is first sent, so a movement that cannot be sent yet never leaves a gap.
  number      int,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','rejected','accepted','left_out')),
  attempts    int  NOT NULL DEFAULT 0,
  next_try    timestamptz NOT NULL DEFAULT now(),
  error       text,
  request     jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id), UNIQUE (org_id, environment, number),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id)
);
CREATE INDEX etims_stock_waiting ON etims_stock (org_id, environment, id) WHERE status IN ('queued','rejected');
CREATE INDEX etims_stock_doc ON etims_stock (org_id, document_id);
CREATE TABLE etims_stock_lines (
  org_id    uuid NOT NULL,
  record_id bigint NOT NULL,
  item_id   uuid NOT NULL,
  quantity  numeric(18,4) NOT NULL, -- below zero when goods leave
  net       numeric(18,2) NOT NULL CHECK (net >= 0),
  tax       numeric(18,2) NOT NULL CHECK (tax >= 0),
  PRIMARY KEY (record_id, item_id),
  FOREIGN KEY (org_id, record_id) REFERENCES etims_stock (org_id, id),
  FOREIGN KEY (org_id, item_id) REFERENCES items (org_id, id)
);
CREATE INDEX etims_stock_lines_item ON etims_stock_lines (org_id, item_id);

-- Invoices and credit notes that suppliers reported to KRA under this business's PIN. A person decides which ones to accept.
CREATE TABLE etims_purchases (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  environment  text NOT NULL,
  supplier_pin text NOT NULL,
  supplier_branch text NOT NULL,
  supplier     text NOT NULL,
  invoice_no   numeric(38,0) NOT NULL,
  receipt_type char(1) NOT NULL CHECK (receipt_type IN ('S','R')),
  sale_date    date NOT NULL,
  total        numeric(18,2) NOT NULL,
  tax          numeric(18,2) NOT NULL,
  data         jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new','hidden','queued','rejected','accepted')),
  document_id  uuid,
  expense_id   uuid,
  number       int,
  attempts     int NOT NULL DEFAULT 0,
  next_try     timestamptz NOT NULL DEFAULT now(),
  error        text,
  request      jsonb,
  found_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, environment, supplier_pin, supplier_branch, invoice_no, receipt_type),
  UNIQUE (org_id, environment, number),
  UNIQUE (org_id, document_id), UNIQUE (org_id, expense_id),
  CHECK (document_id IS NULL OR expense_id IS NULL),
  CHECK (status IN ('new','hidden') OR document_id IS NOT NULL OR expense_id IS NOT NULL),
  -- Deleting the draft made from an invoice only undoes the link.
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id) ON DELETE SET NULL (document_id),
  FOREIGN KEY (org_id, expense_id)  REFERENCES expenses (org_id, id)
);
CREATE INDEX etims_purchases_list ON etims_purchases (org_id, environment, status, sale_date DESC);
CREATE TABLE etims_fetches (
  org_id      uuid NOT NULL REFERENCES organizations(id),
  environment text NOT NULL,
  fetched_at  timestamptz,          -- the last time KRA answered
  tried_at    timestamptz NOT NULL DEFAULT now(),
  error       text,
  PRIMARY KEY (org_id, environment)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['etims_products','etims_stock','etims_stock_lines','etims_purchases','etims_fetches'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY own_org ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON etims_products, etims_stock, etims_purchases, etims_fetches TO hesabu_app;
GRANT SELECT, INSERT ON etims_stock_lines TO hesabu_app;

-- Products whose quantity KRA does not have yet, and which have no movement still on its way.
CREATE VIEW etims_balances_due WITH (security_invoker = true) AS
  SELECT p.org_id, p.environment, p.item_id, p.item_code, p.next_try, round(i.quantity, 2) AS quantity
  FROM etims_products p JOIN items i ON i.org_id = p.org_id AND i.id = p.item_id
  WHERE p.registered AND p.balance IS DISTINCT FROM round(i.quantity, 2)
    AND NOT EXISTS (SELECT 1 FROM etims_stock_lines l JOIN etims_stock q ON q.id = l.record_id
                    WHERE l.org_id = p.org_id AND l.item_id = p.item_id AND q.environment = p.environment AND q.status IN ('queued','rejected'));
GRANT SELECT ON etims_balances_due TO hesabu_app;

CREATE OR REPLACE FUNCTION etims_due() RETURNS TABLE (org_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT e.org_id, e.updated_by FROM etims_settings e
   WHERE EXISTS (SELECT 1 FROM etims_submissions s WHERE s.org_id = e.org_id AND s.status = 'queued' AND s.next_try <= now())
      OR EXISTS (SELECT 1 FROM etims_stock s WHERE s.org_id = e.org_id AND s.status = 'queued' AND s.next_try <= now())
      OR EXISTS (SELECT 1 FROM etims_purchases p WHERE p.org_id = e.org_id AND p.status = 'queued' AND p.next_try <= now())
      OR (e.is_active AND e.sends_stock AND EXISTS (SELECT 1 FROM etims_balances_due b WHERE b.org_id = e.org_id AND b.environment = e.environment AND b.next_try <= now()))
      OR (e.is_active AND e.sends_purchases AND NOT EXISTS (SELECT 1 FROM etims_fetches f WHERE f.org_id = e.org_id AND f.environment = e.environment AND f.tried_at > now() - interval '2 hours')) $$;

-- What a business sends to KRA, for the menu. It is read together with the list of businesses, before one is chosen.
CREATE FUNCTION kra_sends(org uuid) RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT array_remove(ARRAY[CASE WHEN e.sends_stock THEN 'stock' END, CASE WHEN e.sends_purchases THEN 'purchases' END], NULL)
   FROM etims_settings e JOIN memberships m ON m.org_id = e.org_id AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
   WHERE e.org_id = org AND e.is_active $$;
REVOKE ALL ON FUNCTION kra_sends(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kra_sends(uuid) TO hesabu_app;
