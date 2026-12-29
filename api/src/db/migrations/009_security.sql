-- ---------------------------------------------------------------- sessions end when forgotten, and can be seen
ALTER TABLE sessions ADD COLUMN last_seen timestamptz NOT NULL DEFAULT now(), ADD COLUMN device text;

-- ---------------------------------------------------------------- a business always keeps an owner, and a former owner keeps no way back
CREATE FUNCTION keep_an_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.role = 'owner' AND (TG_OP = 'DELETE' OR NEW.role <> 'owner') THEN
    -- Waits for any other change to the same business, so two owners removing each other at the same moment cannot both succeed.
    PERFORM 1 FROM organizations WHERE id = OLD.org_id FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM memberships WHERE org_id = OLD.org_id AND role = 'owner') THEN
      RAISE EXCEPTION 'A business needs at least one owner.' USING ERRCODE = 'HB006';
    END IF;
    DELETE FROM invitations WHERE org_id = OLD.org_id AND invited_by = OLD.user_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER keep_an_owner AFTER UPDATE OR DELETE ON memberships FOR EACH ROW EXECUTE FUNCTION keep_an_owner();

-- ---------------------------------------------------------------- invitations waiting for the person who is signed in
CREATE FUNCTION my_invitations() RETURNS TABLE (id uuid, org_id uuid, email text, role text, role_id uuid, operator boolean, business text, invited_by text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT i.id, i.org_id, i.email, i.role, i.role_id, i.operator, o.name, u.name FROM invitations i JOIN organizations o ON o.id = i.org_id JOIN users me ON lower(me.email) = lower(i.email) LEFT JOIN users u ON u.id = i.invited_by
   WHERE me.id = nullif(current_setting('app.user_id', true), '')::uuid AND i.expires_at > now() ORDER BY i.created_at $$;
REVOKE ALL ON FUNCTION my_invitations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_invitations() TO hesabu_app;
