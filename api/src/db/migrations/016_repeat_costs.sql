-- Hesabu 0.17: bills and expenses that repeat, beside invoices that repeat.
-- The table keeps its first name. `kind` says what each schedule makes. An expense has no supplier record, so what it needs is in `expense`.
ALTER TABLE recurring_invoices
  ADD COLUMN kind text NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice','bill','expense')),
  ADD COLUMN expense jsonb,
  ADD COLUMN project_id uuid,
  ADD COLUMN location_id uuid,
  ALTER COLUMN contact_id DROP NOT NULL,
  ADD FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id),
  ADD FOREIGN KEY (org_id, location_id) REFERENCES locations (org_id, id),
  ADD CHECK ((kind = 'expense') = (contact_id IS NULL)),
  ADD CHECK ((kind = 'expense') = (expense IS NOT NULL)),
  -- An expense has no draft, and only customers are emailed.
  ADD CHECK (kind <> 'expense' OR auto_post),
  ADD CHECK (kind = 'invoice' OR NOT auto_email);
