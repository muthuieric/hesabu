-- ---------------------------------------------------------------- one private page for each customer: everything they owe, and paying it
CREATE TABLE contact_links (
  contact_id uuid PRIMARY KEY,
  org_id     uuid NOT NULL REFERENCES organizations(id),
  token      text NOT NULL, -- encrypted, so the same link can be shown to the business again
  hash       text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  seen_at    timestamptz,
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id) ON DELETE CASCADE
);
ALTER TABLE contact_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_org    ON contact_links USING (org_id = current_org()) WITH CHECK (org_id = current_org());
CREATE POLICY may_see    ON contact_links AS RESTRICTIVE FOR SELECT USING (may('sales', 'view'));
CREATE POLICY may_add    ON contact_links AS RESTRICTIVE FOR INSERT WITH CHECK (may('sales', 'edit'));
CREATE POLICY may_change ON contact_links AS RESTRICTIVE FOR UPDATE USING (may('sales', 'edit'));
CREATE POLICY may_remove ON contact_links AS RESTRICTIVE FOR DELETE USING (may('sales', 'edit'));
GRANT SELECT, INSERT, DELETE ON contact_links TO hesabu_app;
GRANT UPDATE (seen_at) ON contact_links TO hesabu_app;
-- Links to single documents that were opened from an account page stop working together with it.
ALTER TABLE document_links ADD COLUMN from_account boolean NOT NULL DEFAULT false;
-- Someone opening a link has no account. This finds one customer, and only for whoever holds the secret.
CREATE FUNCTION contact_by_link(h text) RETURNS TABLE (org_id uuid, contact_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT l.org_id, l.contact_id, l.created_by FROM contact_links l WHERE l.hash = h $$;
REVOKE ALL ON FUNCTION contact_by_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION contact_by_link(text) TO hesabu_app;

-- ---------------------------------------------------------------- deposits on quotes
-- A deposit has its own invoice, because VAT is due when it is paid. It is not income until the work is done, so it waits in Customer Deposits.
DO $$
DECLARE o uuid; c text;
BEGIN
  FOR o IN SELECT id FROM organizations LOOP
    c := '2400';
    WHILE EXISTS (SELECT 1 FROM accounts WHERE org_id = o AND code = c) LOOP c := c || '0'; END LOOP;
    INSERT INTO accounts (org_id, code, name, type, subtype, system_key) VALUES (o, c, 'Customer Deposits', 'liability', 'current', 'customer_deposits');
  END LOOP;
END $$;
ALTER TABLE documents
  ADD COLUMN deposit_percent    int CHECK (deposit_percent BETWEEN 1 AND 90), -- on a quote: what is asked for. On a deposit invoice: what it was
  ADD COLUMN deposit_for        uuid, -- on a deposit invoice: the quote
  ADD COLUMN deposit_invoice_id uuid, -- on the final invoice: the deposit invoice that was taken off
  ADD FOREIGN KEY (org_id, deposit_for)        REFERENCES documents (org_id, id),
  ADD FOREIGN KEY (org_id, deposit_invoice_id) REFERENCES documents (org_id, id),
  ADD CONSTRAINT deposits_are_invoices CHECK ((deposit_for IS NULL AND deposit_invoice_id IS NULL) OR kind = 'invoice'),
  ADD CONSTRAINT deposit_or_final CHECK (num_nonnulls(deposit_for, deposit_invoice_id) <= 1);
CREATE UNIQUE INDEX one_deposit_per_quote ON documents (org_id, deposit_for) WHERE deposit_for IS NOT NULL AND status <> 'void';
CREATE INDEX documents_deposit_invoice ON documents (org_id, deposit_invoice_id) WHERE deposit_invoice_id IS NOT NULL;

-- An invoice that was voided no longer stops the quote from being invoiced again.
DROP INDEX one_invoice_per_quote;
CREATE UNIQUE INDEX one_invoice_per_quote ON documents (org_id, source_id) WHERE kind = 'invoice' AND source_id IS NOT NULL AND status <> 'void';

-- ---------------------------------------------------------------- a payment can be for everything a customer owes, not only for one invoice
ALTER TABLE mpesa_requests
  ALTER COLUMN document_id DROP NOT NULL,
  ADD COLUMN contact_id uuid,
  ADD COLUMN reference  text, -- what the customer sees on the phone
  ADD FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  ADD CONSTRAINT for_one_thing CHECK (num_nonnulls(document_id, contact_id) = 1);
CREATE INDEX mpesa_requests_contact ON mpesa_requests (org_id, contact_id) WHERE contact_id IS NOT NULL;
ALTER TABLE card_payments
  ALTER COLUMN document_id DROP NOT NULL,
  ADD COLUMN contact_id uuid,
  ADD COLUMN about      text, -- money that is not from a customer of the business, such as a Hesabu subscription
  ADD FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  ADD CONSTRAINT for_one_thing CHECK (num_nonnulls(document_id, contact_id, about) = 1);
CREATE INDEX card_payments_contact ON card_payments (org_id, contact_id, created_at DESC) WHERE contact_id IS NOT NULL;

-- ---------------------------------------------------------------- paying for Hesabu by card, through the operator's own Paystack account
ALTER TABLE subscription_prompts
  ALTER COLUMN phone DROP NOT NULL,
  ADD COLUMN method     text NOT NULL DEFAULT 'mpesa' CHECK (method IN ('mpesa','card')),
  ADD COLUMN url        text,
  ADD COLUMN checks     int NOT NULL DEFAULT 0,
  ADD COLUMN next_check timestamptz NOT NULL DEFAULT now() + interval '45 seconds',
  ADD CONSTRAINT phone_for_mpesa CHECK (method = 'card' OR phone IS NOT NULL);
GRANT UPDATE (url, checks, next_check) ON subscription_prompts TO hesabu_app;
-- Who receives subscription money by card. Only a live connection counts, because a test payment is not money.
CREATE FUNCTION billing_card_receiver() RETURNS TABLE (org_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT s.org_id, s.updated_by FROM billing_settings b JOIN card_settings s ON s.org_id = b.billing_org_id WHERE b.is_on AND s.is_on AND s.is_live $$;
REVOKE ALL ON FUNCTION billing_card_receiver() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_card_receiver() TO hesabu_app;
CREATE OR REPLACE FUNCTION subscription_prompts_due() RETURNS TABLE (org_id uuid, id uuid, created_by uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT p.org_id, p.id, p.created_by FROM subscription_prompts p WHERE p.status = 'pending' AND p.next_check <= now() ORDER BY p.next_check LIMIT 200 $$;
/* The same as before, except that a card payment is never mistaken for M-Pesa money of the same amount.
   Called only after Safaricom or Paystack itself has said it was paid. */
CREATE OR REPLACE FUNCTION subscription_prompt_paid(prompt uuid, receiver_org uuid, paid_on date) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p subscription_prompts; s subscriptions; pay bigint; ref text;
BEGIN
  SELECT * INTO p FROM subscription_prompts WHERE id = prompt AND receiver = receiver_org;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO s FROM subscriptions WHERE org_id = p.org_id FOR UPDATE;
  SELECT * INTO p FROM subscription_prompts WHERE id = prompt FOR UPDATE;
  IF p.status <> 'pending' THEN RETURN NULL; END IF;
  ref := CASE p.method WHEN 'card' THEN 'CARD-' ELSE 'PROMPT-' END || p.id;
  IF p.method = 'mpesa' THEN
    SELECT x.id INTO pay FROM subscription_payments x WHERE x.org_id = p.org_id AND x.amount = p.amount AND x.at >= p.created_at AND coalesce(x.reference, '') NOT LIKE 'CARD-%'
      AND NOT EXISTS (SELECT 1 FROM subscription_prompts q WHERE q.payment_id = x.id) ORDER BY x.id LIMIT 1;
  END IF;
  IF pay IS NULL THEN
    PERFORM extend_subscription(p.org_id, p.plan_id, p.amount, ref, paid_on);
    SELECT x.id INTO pay FROM subscription_payments x WHERE x.reference = ref;
  END IF;
  UPDATE subscription_prompts SET status = 'paid', detail = NULL, payment_id = pay WHERE id = prompt;
  RETURN s.code;
END $$;
