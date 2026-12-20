-- F18 security review fixes: L5 (old rows, then the checks validated), L4 (the fill trigger
-- computes the subject and the id for every non-owner session) and L2 (network details only
-- through a definer reader that wants a real admin and the 90-day line).

-- ---------------------------------------------------------------- L5: old rows, then VALIDATE

-- The two checks were NOT VALID, yet Postgres re-checks them on every UPDATE, so one old row that
-- breaks them would stop the nightly cleanup's UPDATE. Such rows are fixed here, then the checks
-- are validated, so a bad row fails this deploy loudly instead of the job every night. Entries
-- never change (trigger `audit_logs_no_change`), so it is set aside for these two statements only.
ALTER TABLE "audit_logs" DISABLE TRIGGER "audit_logs_no_change";

UPDATE "audit_logs" SET "ip" = NULL WHERE "ip" = 'unknown';

-- An object over 8 KB keeps its first 50 key names; anything else that isn't an object is
-- wrapped (or, if large, marked) so the row reads as an object.
UPDATE "audit_logs" SET "data" = CASE
    WHEN jsonb_typeof("data") = 'null' THEN NULL
    WHEN jsonb_typeof("data") = 'object' THEN jsonb_build_object('truncated', true, 'keys', (
      SELECT coalesce(jsonb_agg(left(k.key, 64)), '[]'::jsonb)
      FROM (SELECT key FROM jsonb_object_keys("data") AS key LIMIT 50) k))
    WHEN octet_length("data"::text) <= 8000 THEN jsonb_build_object('value', "data")
    ELSE jsonb_build_object('truncated', true)
  END
WHERE "data" IS NOT NULL
  AND (jsonb_typeof("data") <> 'object' OR octet_length("data"::text) > 8192);

ALTER TABLE "audit_logs" ENABLE TRIGGER "audit_logs_no_change";

ALTER TABLE "audit_logs" VALIDATE CONSTRAINT "audit_logs_ip_known";
ALTER TABLE "audit_logs" VALIDATE CONSTRAINT "audit_logs_data_shape";

-- ---------------------------------------------------------------- L4: the fill trigger

-- A non-owner session never names the entry's subject or its id: the subject comes from the
-- target (so the demo marks derived from it can't be steered), and the id from the sequence.
DO $migration$
DECLARE
  owner_name text := (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = 'public.audit_logs'::regclass);
BEGIN
  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION audit_logs_fill() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
      AS $body$
    BEGIN
      -- Not a migration or the seed: the database's clock, subject and id, never the caller's.
      IF session_user <> %1$L THEN
        NEW.created_at := app_now();
        NEW.subject_id := app_audit_subject(NEW.target_type, NEW.target_id);
        NEW.id := nextval(pg_get_serial_sequence('public.audit_logs', 'id'));
      ELSE
        NEW.subject_id := coalesce(NEW.subject_id, app_audit_subject(NEW.target_type, NEW.target_id));
      END IF;
      NEW.actor_role := coalesce(NEW.actor_role, app_role());
      IF session_user <> %1$L OR NEW.is_demo IS NULL THEN
        NEW.is_demo := app_is_demo() OR app_audit_user_is_demo(NEW.actor_id)
          OR app_audit_user_is_demo(NEW.subject_id);
      END IF;
      IF session_user <> %1$L OR NOT NEW.demo_visible THEN
        NEW.demo_visible := NEW.is_demo OR app_shown_to_demo(NEW.actor_id)
          OR app_shown_to_demo(NEW.subject_id);
      END IF;
      RETURN NEW;
    END
    $body$;
  $fn$, owner_name);
END
$migration$;

REVOKE ALL ON FUNCTION audit_logs_fill() FROM PUBLIC;

-- ---------------------------------------------------------------- L2: network details

-- Only a real, active admin reads an entry's address and device, and only inside the 90-day
-- line (and the 13-month one). The app's own reads never select the two columns.
CREATE OR REPLACE FUNCTION app_audit_network(p_id bigint)
  RETURNS TABLE (ip text, user_agent text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT a.ip, a.user_agent FROM audit_logs a
    WHERE a.id = p_id
      AND app_role() = 'admin' AND NOT app_is_demo() AND app_is_active_admin(app_user_id())
      AND a.created_at >= app_audit_network_floor(now())
      AND a.created_at >= app_audit_floor(now())
  $$;

REVOKE ALL ON FUNCTION app_audit_network(bigint) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    -- Every column but `ip` and `user_agent`; counts and the row policy need nothing more.
    REVOKE SELECT ON "audit_logs" FROM foodz_app;
    GRANT SELECT ("id", "actor_id", "actor_role", "action", "target_type", "target_id", "data",
      "created_at", "is_demo", "subject_id", "demo_visible") ON "audit_logs" TO foodz_app;
    GRANT EXECUTE ON FUNCTION app_audit_network(bigint) TO foodz_app;
  END IF;
END
$$;
