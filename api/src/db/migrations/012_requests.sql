-- ---------------------------------------------------------------- people who ask for an account, and messages from the public pages
-- These belong to whoever runs this server, not to any business, so they have no org_id.
CREATE TABLE requests (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('access','message')),
  name       text NOT NULL CHECK (length(name) <= 100),
  email      text NOT NULL CHECK (length(email) <= 200),
  phone      text CHECK (length(phone) <= 30),
  business   text CHECK (length(business) <= 120),
  message    text CHECK (length(message) <= 2000),
  status     text NOT NULL DEFAULT 'new' CHECK (status IN ('new','approved','declined','done')),
  handled_by uuid REFERENCES users(id),
  handled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'new') = (handled_at IS NULL)),
  CHECK (kind = 'access' OR status IN ('new','done'))
);
CREATE INDEX requests_list ON requests (status, created_at DESC);
-- What someone wrote can never be changed, only answered or deleted.
GRANT SELECT, INSERT, DELETE ON requests TO hesabu_app;
GRANT UPDATE (status, handled_by, handled_at) ON requests TO hesabu_app;
ALTER TABLE requests ENABLE ROW LEVEL SECURITY;
-- The database checks for itself that the person asking is an operator. The word of the app is not enough.
CREATE FUNCTION operator_signed_in() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT is_operator() AND EXISTS (SELECT 1 FROM users u WHERE u.id = nullif(current_setting('app.user_id', true), '')::uuid AND u.is_operator) $$;
-- Anyone may send one, but it always starts unanswered, and the sender cannot read any back.
CREATE POLICY anyone_sends      ON requests FOR INSERT WITH CHECK (status = 'new' AND handled_by IS NULL);
CREATE POLICY operator_reads    ON requests FOR SELECT USING (operator_signed_in());
CREATE POLICY operator_answers  ON requests FOR UPDATE USING (operator_signed_in()) WITH CHECK (operator_signed_in());
CREATE POLICY operator_removes  ON requests FOR DELETE USING (operator_signed_in());
