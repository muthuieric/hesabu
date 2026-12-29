-- One-time links for choosing a new password. Only a hash is kept, so a copy of the database cannot be used to sign in.
CREATE TABLE password_resets (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
GRANT SELECT, INSERT, DELETE ON password_resets TO hesabu_app;
CREATE INDEX password_resets_user ON password_resets (user_id);
CREATE INDEX sessions_user ON sessions (user_id);

-- Lists are read by date most of the time.
CREATE INDEX payments_list      ON payments (org_id, kind, payment_date DESC);
CREATE INDEX expenses_list      ON expenses (org_id, expense_date DESC);
CREATE INDEX documents_contact  ON documents (org_id, contact_id);
CREATE INDEX audit_log_list     ON audit_log (org_id, id DESC);
