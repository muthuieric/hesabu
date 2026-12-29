-- ---------------------------------------------------------------- a private link for a customer to see, answer and pay a document
CREATE TABLE document_links (
  document_id uuid PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES organizations(id),
  token       text NOT NULL, -- encrypted, so the same link can be shown to the business again
  hash        text NOT NULL UNIQUE,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  seen_at     timestamptz,
  answer      text CHECK (answer IN ('accepted','declined')),
  answered_by text CHECK (length(answered_by) <= 100),
  answer_note text CHECK (length(answer_note) <= 500),
  answered_at timestamptz,
  CHECK ((answer IS NULL) = (answered_at IS NULL)),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id) ON DELETE CASCADE
);
-- Someone opening a link has no account. This finds one document, and only for whoever holds its secret.
CREATE FUNCTION document_by_link(h text) RETURNS TABLE (org_id uuid, document_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT l.org_id, l.document_id, l.created_by FROM document_links l WHERE l.hash = h $$;
REVOKE ALL ON FUNCTION document_by_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION document_by_link(text) TO hesabu_app;

-- ---------------------------------------------------------------- projects: where each one stands, and the hours worked on it
ALTER TABLE projects
  ADD COLUMN status        text NOT NULL DEFAULT 'active' CHECK (status IN ('planned','active','on_hold','done')),
  ADD COLUMN priority      text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
  ADD COLUMN due_on        date,
  ADD COLUMN budget        numeric(18,2) CHECK (budget >= 0),
  ADD COLUMN hours_planned numeric(9,2) CHECK (hours_planned >= 0),
  ADD COLUMN hourly_rate   numeric(18,2) CHECK (hourly_rate >= 0),
  ADD COLUMN about         text;
UPDATE projects SET status = 'done' WHERE NOT is_active;

CREATE TABLE time_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  project_id  uuid NOT NULL,
  user_id     uuid NOT NULL REFERENCES users(id),
  worked_on   date NOT NULL,
  minutes     int  NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  note        text,
  billable    boolean NOT NULL DEFAULT true,
  document_id uuid, -- the invoice it went on
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (billable OR document_id IS NULL),
  FOREIGN KEY (org_id, project_id)  REFERENCES projects (org_id, id),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id) ON DELETE SET NULL (document_id)
);
CREATE INDEX time_entries_project ON time_entries (org_id, project_id, worked_on DESC);
CREATE INDEX time_entries_person  ON time_entries (org_id, user_id, worked_on DESC);
CREATE INDEX time_entries_document ON time_entries (document_id) WHERE document_id IS NOT NULL;

-- Which expenses a customer has been charged for. Expenses themselves never change once recorded.
CREATE TABLE expenses_billed (
  expense_id  uuid PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES organizations(id),
  document_id uuid NOT NULL,
  FOREIGN KEY (org_id, expense_id)  REFERENCES expenses (org_id, id),
  FOREIGN KEY (org_id, document_id) REFERENCES documents (org_id, id) ON DELETE CASCADE
);
CREATE INDEX expenses_billed_document ON expenses_billed (document_id);

-- ---------------------------------------------------------------- customers and suppliers: who to talk to, what was said, and when to call again
CREATE TABLE contact_people (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  contact_id uuid NOT NULL,
  name       text NOT NULL,
  job        text,
  phone      text,
  email      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX contact_people_contact ON contact_people (org_id, contact_id);
CREATE TABLE contact_notes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  contact_id uuid NOT NULL,
  body       text NOT NULL CHECK (length(body) <= 2000),
  follow_up  date,
  done_at    timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (done_at IS NULL OR follow_up IS NOT NULL),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX contact_notes_contact ON contact_notes (org_id, contact_id, created_at DESC);
CREATE INDEX contact_notes_due ON contact_notes (org_id, follow_up) WHERE done_at IS NULL AND follow_up IS NOT NULL;

-- ---------------------------------------------------------------- staff: their own sign-in, leave they ask for, and their papers
ALTER TABLE employees ADD COLUMN user_id uuid REFERENCES users(id), ADD UNIQUE (org_id, user_id);
ALTER TABLE leave_entries ADD UNIQUE (org_id, id);
CREATE TABLE leave_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  employee_id uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('annual','sick','maternity','paternity','compassionate','unpaid')),
  starts      date NOT NULL,
  ends        date NOT NULL CHECK (ends >= starts),
  days        numeric(5,1) NOT NULL CHECK (days > 0),
  note        text,
  status      text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','declined','cancelled')),
  answer      text,
  decided_by  uuid REFERENCES users(id),
  decided_at  timestamptz,
  entry_id    uuid,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'waiting') = (decided_at IS NULL)),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id),
  FOREIGN KEY (org_id, entry_id)    REFERENCES leave_entries (org_id, id) ON DELETE SET NULL (entry_id)
);
CREATE INDEX leave_requests_list ON leave_requests (org_id, status, created_at DESC);
CREATE INDEX leave_requests_mine ON leave_requests (org_id, created_by, created_at DESC);

ALTER TABLE attachments ADD COLUMN contact_id uuid, ADD COLUMN employee_id uuid,
  ADD FOREIGN KEY (org_id, contact_id)  REFERENCES contacts (org_id, id),
  ADD FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id),
  ADD CONSTRAINT attached_once CHECK (num_nonnulls(document_id, expense_id, contact_id, employee_id) <= 1);
CREATE INDEX attachments_contact  ON attachments (contact_id)  WHERE contact_id IS NOT NULL;
CREATE INDEX attachments_employee ON attachments (employee_id) WHERE employee_id IS NOT NULL;

-- A person sees their own work record without seeing anyone else's pay. These look up only whoever is signed in.
CREATE FUNCTION my_employee() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT e.id FROM employees e JOIN memberships m ON m.org_id = e.org_id AND m.user_id = e.user_id WHERE e.org_id = current_org() AND e.user_id = current_user_id() $$;
CREATE FUNCTION my_leave() RETURNS TABLE (name text, start_date date, end_date date, leave_days numeric, leave_from date, leave_opening numeric, taken numeric)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT e.name, e.start_date, e.end_date, e.leave_days, coalesce(e.leave_from, e.start_date), e.leave_opening,
     coalesce((SELECT sum(l.days) FROM leave_entries l WHERE l.employee_id = e.id AND l.kind = 'annual' AND l.starts >= coalesce(e.leave_from, e.start_date)), 0)
   FROM employees e WHERE e.id = my_employee() $$;
CREATE FUNCTION my_payslips() RETURNS SETOF payslips LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT s.* FROM payslips s JOIN payroll_runs r ON r.id = s.run_id WHERE s.employee_id = my_employee() AND r.status = 'posted' $$;
CREATE FUNCTION my_payslip_months() RETURNS TABLE (id uuid, period date) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT s.id, r.period FROM my_payslips() s JOIN payroll_runs r ON r.id = s.run_id $$;
CREATE FUNCTION works_in(uid uuid) RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT coalesce(array_agg(e.org_id), '{}') FROM employees e WHERE e.user_id = uid AND uid = current_user_id() $$;
REVOKE ALL ON FUNCTION my_employee(), my_leave(), my_payslips(), my_payslip_months(), works_in(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_employee(), my_leave(), my_payslips(), my_payslip_months(), works_in(uuid) TO hesabu_app;

-- ---------------------------------------------------------------- every business sees only its own, and every person only their part
CREATE FUNCTION contact_area(c uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT CASE kind WHEN 'supplier' THEN 'purchases' ELSE 'sales' END FROM contacts WHERE id = c $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_links','time_entries','expenses_billed','contact_people','contact_notes','leave_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY own_org ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['contact_people','contact_notes'] LOOP
    EXECUTE format('CREATE POLICY may_see ON %I AS RESTRICTIVE FOR SELECT USING (may(contact_area(contact_id), ''view''))', t);
    EXECUTE format('CREATE POLICY may_add ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (may(contact_area(contact_id), ''edit''))', t);
    EXECUTE format('CREATE POLICY may_change ON %I AS RESTRICTIVE FOR UPDATE USING (may(contact_area(contact_id), ''edit''))', t);
    EXECUTE format('CREATE POLICY may_remove ON %I AS RESTRICTIVE FOR DELETE USING (may(contact_area(contact_id), ''edit''))', t);
  END LOOP;
END $$;
CREATE POLICY may_add    ON document_links AS RESTRICTIVE FOR INSERT WITH CHECK (may('sales', 'edit'));
CREATE POLICY may_remove ON document_links AS RESTRICTIVE FOR DELETE USING (may('sales', 'edit'));
-- Your own hours are always yours to see. Everyone's are for those who look after sales or the books.
CREATE POLICY may_see    ON time_entries AS RESTRICTIVE FOR SELECT USING (user_id = current_user_id() OR may('sales', 'view') OR may('accounting', 'view'));
CREATE POLICY own_hours  ON time_entries AS RESTRICTIVE FOR INSERT WITH CHECK (user_id = current_user_id());
CREATE POLICY may_change ON time_entries AS RESTRICTIVE FOR UPDATE USING (user_id = current_user_id() OR may('sales', 'edit') OR may('accounting', 'edit'));
CREATE POLICY may_remove ON time_entries AS RESTRICTIVE FOR DELETE USING (user_id = current_user_id() OR may('sales', 'edit') OR may('accounting', 'edit'));
CREATE POLICY may_add    ON expenses_billed AS RESTRICTIVE FOR INSERT WITH CHECK (may('sales', 'edit'));
CREATE POLICY may_remove ON expenses_billed AS RESTRICTIVE FOR DELETE USING (may('sales', 'edit'));
-- You ask only for yourself, and can only take back what is not answered yet.
CREATE POLICY may_see    ON leave_requests AS RESTRICTIVE FOR SELECT USING (created_by = current_user_id() OR may('payroll', 'view'));
CREATE POLICY may_ask    ON leave_requests AS RESTRICTIVE FOR INSERT WITH CHECK (status = 'waiting' AND created_by = current_user_id() AND employee_id = my_employee());
CREATE POLICY may_answer ON leave_requests AS RESTRICTIVE FOR UPDATE USING (may('payroll', 'edit') OR (created_by = current_user_id() AND status = 'waiting'))
  WITH CHECK (may('payroll', 'edit') OR (created_by = current_user_id() AND status = 'cancelled'));
-- Contracts, certificates and copies of IDs are as private as pay.
CREATE POLICY staff_see    ON attachments AS RESTRICTIVE FOR SELECT USING (employee_id IS NULL OR may('payroll', 'view'));
CREATE POLICY staff_add    ON attachments AS RESTRICTIVE FOR INSERT WITH CHECK (employee_id IS NULL OR may('payroll', 'edit'));
CREATE POLICY staff_change ON attachments AS RESTRICTIVE FOR UPDATE USING (employee_id IS NULL OR may('payroll', 'edit'));
CREATE POLICY staff_remove ON attachments AS RESTRICTIVE FOR DELETE USING (employee_id IS NULL OR may('payroll', 'edit'));

GRANT SELECT, INSERT, UPDATE, DELETE ON document_links, time_entries, contact_people, contact_notes TO hesabu_app;
GRANT SELECT, INSERT, DELETE ON expenses_billed TO hesabu_app;
GRANT SELECT, INSERT ON leave_requests TO hesabu_app;
GRANT UPDATE (status, answer, decided_by, decided_at, entry_id) ON leave_requests TO hesabu_app;

-- ---------------------------------------------------------------- a role for people who only see their own hours, leave and payslips
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check,
  ADD CONSTRAINT memberships_role_check CHECK (role IN ('owner','accountant','sales','purchases','payroll','viewer','staff','custom'));

-- ---------------------------------------------------------------- plans: how many people each allows, and paying from the Subscription page
ALTER TABLE plans ADD COLUMN max_people int CHECK (max_people > 0), DROP CONSTRAINT plans_name_key, ADD UNIQUE (name, months);
CREATE TABLE subscription_prompts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  receiver    uuid NOT NULL REFERENCES organizations(id),
  plan_id     uuid NOT NULL REFERENCES plans(id),
  phone       text NOT NULL,
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  checkout_id text UNIQUE,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  detail      text,
  payment_id  bigint UNIQUE REFERENCES subscription_payments(id),
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_prompts_org ON subscription_prompts (org_id, created_at DESC);
ALTER TABLE subscription_prompts ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_org    ON subscription_prompts USING (org_id = current_org()) WITH CHECK (org_id = current_org());
CREATE POLICY owner_only ON subscription_prompts AS RESTRICTIVE USING (is_owner()) WITH CHECK (is_owner() AND status <> 'paid');
GRANT SELECT, INSERT ON subscription_prompts TO hesabu_app;
GRANT UPDATE (checkout_id, status, detail) ON subscription_prompts TO hesabu_app;

-- Who receives subscription money, when they can take it by M-Pesa.
CREATE FUNCTION billing_receiver() RETURNS TABLE (org_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT m.org_id, m.updated_by FROM billing_settings b JOIN mpesa_settings m ON m.org_id = b.billing_org_id WHERE b.is_on $$;
CREATE FUNCTION subscription_prompts_due() RETURNS TABLE (org_id uuid, id uuid, created_by uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT p.org_id, p.id, p.created_by FROM subscription_prompts p WHERE p.status = 'pending' AND p.created_at < now() - interval '45 seconds' $$;
/* Marks a prompt as paid and extends the business. If the same money already arrived as an ordinary paybill payment, it is linked and not counted again.
   Called only after Safaricom itself has said the prompt was paid. */
CREATE FUNCTION subscription_prompt_paid(prompt uuid, receiver_org uuid, paid_on date) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p subscription_prompts; s subscriptions; pay bigint;
BEGIN
  SELECT * INTO p FROM subscription_prompts WHERE id = prompt AND receiver = receiver_org;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO s FROM subscriptions WHERE org_id = p.org_id FOR UPDATE;
  SELECT * INTO p FROM subscription_prompts WHERE id = prompt FOR UPDATE;
  IF p.status <> 'pending' THEN RETURN NULL; END IF;
  SELECT x.id INTO pay FROM subscription_payments x WHERE x.org_id = p.org_id AND x.amount = p.amount AND x.at >= p.created_at
    AND NOT EXISTS (SELECT 1 FROM subscription_prompts q WHERE q.payment_id = x.id) ORDER BY x.id LIMIT 1;
  IF pay IS NULL THEN
    PERFORM extend_subscription(p.org_id, p.plan_id, p.amount, 'PROMPT-' || p.id, paid_on);
    SELECT x.id INTO pay FROM subscription_payments x WHERE x.reference = 'PROMPT-' || p.id;
  END IF;
  UPDATE subscription_prompts SET status = 'paid', detail = NULL, payment_id = pay WHERE id = prompt;
  RETURN s.code;
END $$;
-- The same as before, but a plan the business has just asked to pay for comes first when two plans cost the same.
CREATE OR REPLACE FUNCTION subscription_receipt(receiver uuid, ref text, paid numeric, trans text, paid_on date) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s subscriptions; p plans;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM billing_settings WHERE is_on AND billing_org_id = receiver) THEN RETURN false; END IF;
  SELECT * INTO s FROM subscriptions WHERE code = upper(regexp_replace(coalesce(ref, ''), '\s', '', 'g')) FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM subscription_payments WHERE reference = trans) THEN RETURN false; END IF;
  SELECT * INTO p FROM plans WHERE is_active AND price > 0 AND price <= paid
    ORDER BY EXISTS (SELECT 1 FROM subscription_prompts q WHERE q.org_id = s.org_id AND q.plan_id = plans.id AND q.status = 'pending' AND q.amount = paid) DESC,
      (id = s.plan_id AND price = paid) DESC, price DESC LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM extend_subscription(s.org_id, p.id, paid, trans, paid_on);
  RETURN true;
END $$;
-- How many people a business may have. Empty means no limit: a trial, a free business, or a plan without one.
CREATE FUNCTION people_limit() RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT p.max_people FROM subscriptions s JOIN plans p ON p.id = s.plan_id CROSS JOIN billing_settings b WHERE s.org_id = current_org() AND b.is_on AND NOT s.is_free AND NOT s.is_trial $$;
REVOKE ALL ON FUNCTION billing_receiver(), subscription_prompts_due(), subscription_prompt_paid(uuid, uuid, date), people_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_receiver(), subscription_prompts_due(), subscription_prompt_paid(uuid, uuid, date), people_limit() TO hesabu_app;
