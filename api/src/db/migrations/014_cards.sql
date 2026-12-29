-- ---------------------------------------------------------------- card payments through a business's own Paystack account
CREATE TABLE card_settings (
  org_id         uuid PRIMARY KEY REFERENCES organizations(id),
  secret_key     text NOT NULL, -- encrypted
  is_live        boolean NOT NULL,
  is_on          boolean NOT NULL DEFAULT true,
  account_id     uuid NOT NULL, -- where Paystack holds the money until it pays out
  fee_account_id uuid NOT NULL,
  hook_token     text NOT NULL, -- encrypted
  hook_hash      text NOT NULL UNIQUE,
  updated_by     uuid NOT NULL REFERENCES users(id),
  FOREIGN KEY (org_id, account_id)     REFERENCES accounts (org_id, id),
  FOREIGN KEY (org_id, fee_account_id) REFERENCES accounts (org_id, id)
);

-- One row for each time a customer is sent to Paystack. It enters the ledger only once Paystack itself says it was paid.
CREATE TABLE card_payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  document_id  uuid NOT NULL,
  is_live      boolean NOT NULL,
  amount       numeric(18,2) NOT NULL CHECK (amount > 0),
  fee          numeric(18,2) NOT NULL DEFAULT 0 CHECK (fee >= 0),
  url          text,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  state        text, -- Paystack's own word for it
  detail       text,
  checks       int NOT NULL DEFAULT 0,
  next_check   timestamptz NOT NULL DEFAULT now() + interval '2 minutes',
  paid_on      date,
  payment_id   uuid,
  expense_id   uuid,
  is_dismissed boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (payment_id),
  CHECK ((status = 'paid') = (paid_on IS NOT NULL)),
  CHECK (payment_id IS NULL OR (status = 'paid' AND is_live)), -- a test payment can never reach the books
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id),
  FOREIGN KEY (org_id, payment_id)  REFERENCES payments (org_id, id),
  FOREIGN KEY (org_id, expense_id)  REFERENCES expenses (org_id, id)
);
CREATE INDEX card_payments_document ON card_payments (org_id, document_id, created_at DESC);
CREATE INDEX card_payments_waiting  ON card_payments (next_check) WHERE status = 'pending';

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['card_settings','card_payments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY own_org ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
  END LOOP;
END $$;
CREATE POLICY owner_add    ON card_settings AS RESTRICTIVE FOR INSERT WITH CHECK (is_owner());
CREATE POLICY owner_change ON card_settings AS RESTRICTIVE FOR UPDATE USING (is_owner());
CREATE POLICY may_see      ON card_payments AS RESTRICTIVE FOR SELECT USING (may('sales', 'view'));
CREATE POLICY may_add      ON card_payments AS RESTRICTIVE FOR INSERT WITH CHECK (may('sales', 'edit'));
CREATE POLICY may_change   ON card_payments AS RESTRICTIVE FOR UPDATE USING (may('sales', 'edit'));
GRANT SELECT, INSERT, UPDATE ON card_settings, card_payments TO hesabu_app;

-- Background work and Paystack's messages have no signed-in user. These reveal only which business to work for.
CREATE FUNCTION card_due() RETURNS TABLE (org_id uuid, id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT p.org_id, p.id, s.updated_by FROM card_payments p JOIN card_settings s ON s.org_id = p.org_id
   WHERE p.status = 'pending' AND p.next_check <= now() ORDER BY p.next_check LIMIT 200 $$;
CREATE FUNCTION card_hook(hash text) RETURNS TABLE (org_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT s.org_id, s.updated_by FROM card_settings s WHERE s.hook_hash = hash $$;
REVOKE ALL ON FUNCTION card_due(), card_hook(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION card_due(), card_hook(text) TO hesabu_app;
