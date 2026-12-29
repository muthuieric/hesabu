-- Lets each business hide the parts it does not use. This only tidies the menus: hiding a feature never deletes or locks any data.
ALTER TABLE organizations ADD COLUMN features text[] NOT NULL DEFAULT ARRAY['quotes','recurring','stock','projects','payroll','budgets','currencies']
  CHECK (features <@ ARRAY['quotes','recurring','stock','projects','payroll','budgets','currencies']);
