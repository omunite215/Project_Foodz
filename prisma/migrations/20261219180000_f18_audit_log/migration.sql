-- F18: the audit log becomes readable by ADMIN only, can't be changed, and keeps entries for
-- 13 months and network details for 90 days (contract §2.1, §7, §21.1-21.4).

-- ---------------------------------------------------------------- columns

ALTER TABLE "audit_logs"
  ADD COLUMN "is_demo" boolean,
  ADD COLUMN "subject_id" uuid,
  ADD COLUMN "demo_visible" boolean NOT NULL DEFAULT false;

-- The account an entry is about, from its target (§21.1 step 2). One function, so old rows
-- (the backfill) and new ones (the fill trigger) agree.
CREATE OR REPLACE FUNCTION app_audit_subject(p_type text, p_id text) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  v uuid;
BEGIN
  IF p_id IS NULL OR p_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  CASE p_type
    WHEN 'user' THEN SELECT u.id INTO v FROM users u WHERE u.id = p_id::uuid;
    WHEN 'partner' THEN SELECT p.user_id INTO v FROM delivery_partners p WHERE p.id = p_id::uuid;
    WHEN 'order' THEN SELECT o.user_id INTO v FROM orders o WHERE o.id = p_id::uuid;
    WHEN 'support_case' THEN SELECT c.customer_id INTO v FROM support_cases c WHERE c.id = p_id::uuid;
    WHEN 'session' THEN SELECT s.user_id INTO v FROM sessions s WHERE s.id = p_id::uuid;
    ELSE v := NULL;
  END CASE;
  RETURN v;
END
$$;
REVOKE ALL ON FUNCTION app_audit_subject(text, text) FROM PUBLIC;

-- Is this account a shared demo login? (F2's helper of the same kind was dropped; this one is
-- for the audit log's own trigger and policies.)
CREATE OR REPLACE FUNCTION app_audit_user_is_demo(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT coalesce((SELECT u.is_demo FROM users u WHERE u.id = p_user), false) $$;
REVOKE ALL ON FUNCTION app_audit_user_is_demo(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------- backfill (§21.1 steps 2, 3)

UPDATE "audit_logs" SET "subject_id" = app_audit_subject("target_type", "target_id")
WHERE "target_type" IN ('user', 'partner', 'order', 'support_case', 'session');

UPDATE "audit_logs" SET "demo_visible" = true
WHERE app_shown_to_demo("actor_id") OR app_shown_to_demo("subject_id");

-- ---------------------------------------------------------------- constraints (new rows only)

ALTER TABLE "audit_logs"
  ADD CONSTRAINT "audit_logs_ip_known" CHECK ("ip" IS DISTINCT FROM 'unknown') NOT VALID,
  ADD CONSTRAINT "audit_logs_data_shape" CHECK (
    "data" IS NULL OR (jsonb_typeof("data") = 'object' AND octet_length("data"::text) <= 8192)
  ) NOT VALID;

-- ---------------------------------------------------------------- indexes (§2.1)

CREATE INDEX "audit_logs_created_at_id_idx" ON "audit_logs" ("created_at", "id");
CREATE INDEX "audit_logs_ip_created_at_idx" ON "audit_logs" ("ip", "created_at") WHERE "ip" IS NOT NULL;
CREATE INDEX "audit_logs_action_target_id_idx" ON "audit_logs" ("action", "target_id");
CREATE INDEX "audit_logs_subject_id_created_at_idx" ON "audit_logs" ("subject_id", "created_at")
  WHERE "subject_id" IS NOT NULL;
CREATE INDEX "audit_logs_demo_created_at_idx" ON "audit_logs" ("created_at", "id") WHERE "demo_visible";

-- ---------------------------------------------------------------- the fill trigger (§21.2)

-- The owner's name is read from the table at migration time, so a renamed migrator still works.
DO $migration$
DECLARE
  owner_name text := (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = 'public.audit_logs'::regclass);
BEGIN
  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION audit_logs_fill() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
      AS $body$
    BEGIN
      -- Not a migration or the seed: the database's clock, never the caller's.
      IF session_user <> %1$L THEN
        NEW.created_at := app_now();
      END IF;
      NEW.actor_role := coalesce(NEW.actor_role, app_role());
      NEW.subject_id := coalesce(NEW.subject_id, app_audit_subject(NEW.target_type, NEW.target_id));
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

  -- Nothing changes an entry (§7.1): only the owner's own cleanup function, with its flag set,
  -- may delete rows or clear the network details, and nothing truncates the table.
  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION audit_logs_no_change() RETURNS trigger
      LANGUAGE plpgsql SET search_path = public
      AS $body$
    BEGIN
      IF TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'audit entries can''t be changed' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF current_user <> %1$L OR coalesce(current_setting('foodz.audit_cleanup', true), '') <> 'on' THEN
        RAISE EXCEPTION 'audit entries can''t be changed' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'ip' - 'user_agent') IS DISTINCT FROM (to_jsonb(OLD) - 'ip' - 'user_agent')
          OR NEW.ip IS NOT NULL OR NEW.user_agent IS NOT NULL THEN
          RAISE EXCEPTION 'audit entries can''t be changed' USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN NEW;
      END IF;
      RETURN OLD;
    END
    $body$;
  $fn$, owner_name);
END
$migration$;

REVOKE ALL ON FUNCTION audit_logs_fill(), audit_logs_no_change() FROM PUBLIC;

CREATE TRIGGER "audit_logs_fill" BEFORE INSERT ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_fill();
CREATE TRIGGER "audit_logs_no_change" BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_no_change();
CREATE TRIGGER "audit_logs_no_truncate" BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_no_change();

-- ---------------------------------------------------------------- row-level security (§21.3)

-- Not FORCE: the owner (the cleanup function, the seed, migrations) is exempt.
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    -- The scalar subqueries make each per-session check run once per statement.
    CREATE POLICY "audit_logs_read" ON "audit_logs" FOR SELECT TO foodz_app USING (
      (SELECT app_role()) = 'system'
      OR (SELECT app_is_active_admin(app_user_id()))
      OR ((SELECT app_role() = 'admin' AND app_is_demo()) AND "demo_visible")
      OR "actor_id" = (SELECT app_user_id())
    );
    -- Nobody adds an entry in someone else's name or role (A271.2).
    CREATE POLICY "audit_logs_add" ON "audit_logs" FOR INSERT TO foodz_app WITH CHECK (
      "actor_role" = (SELECT app_role())
      AND "actor_id" IS NOT DISTINCT FROM (SELECT app_user_id())
    );
    GRANT EXECUTE ON FUNCTION app_audit_user_is_demo(uuid) TO foodz_app;
  END IF;
  -- No read-only connection reads the log (AL3.3).
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON "audit_logs" FROM foodz_readonly;
  END IF;
END
$$;

-- ---------------------------------------------------------------- the lines (§1.6)

-- The start (store time) of the store date 13 calendar months before p_at's store date.
CREATE OR REPLACE FUNCTION app_audit_floor(p_at timestamptz) RETURNS timestamp(3)
  LANGUAGE sql STABLE
  AS $$
    SELECT app_store_day_start(
      (app_store_date(timezone('UTC', p_at)::timestamp(3)) - interval '13 months')::date)
  $$;

-- The start of the store date 90 days before p_at's store date.
CREATE OR REPLACE FUNCTION app_audit_network_floor(p_at timestamptz) RETURNS timestamp(3)
  LANGUAGE sql STABLE
  AS $$ SELECT app_store_day_start(app_store_date(timezone('UTC', p_at)::timestamp(3)) - 90) $$;

REVOKE ALL ON FUNCTION app_audit_floor(timestamptz), app_audit_network_floor(timestamptz) FROM PUBLIC;

-- ---------------------------------------------------------------- readers for other features (§7.3)

-- F6: the last withdrawal of a partner application, for the reviewers.
CREATE OR REPLACE FUNCTION app_partner_withdrawal(p_partner uuid, p_since timestamptz)
  RETURNS TABLE (created_at timestamp(3), data jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF NOT (
    app_role() = 'system'
    OR (app_role() IN ('support', 'admin') AND NOT app_is_demo())
    OR (app_role() = 'admin' AND app_is_demo() AND EXISTS (
      SELECT 1 FROM delivery_partners p WHERE p.id = p_partner AND app_shown_to_demo(p.user_id)))
  ) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT a.created_at::timestamp(3), a.data::jsonb FROM audit_logs a
    WHERE a.action = 'partner.withdrawn' AND a.target_type = 'partner' AND a.target_id = p_partner::text
      AND a.created_at >= timezone('UTC', p_since)
    ORDER BY a.created_at DESC
    LIMIT 1;
END
$$;

-- F11: a suspended account's sign-in attempts since its ban started.
CREATE OR REPLACE FUNCTION app_suspended_attempts(p_user uuid, p_since timestamptz)
  RETURNS TABLE (count bigint, last_at timestamp(3))
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF NOT app_can_read_account(p_user) THEN
    RETURN QUERY SELECT 0::bigint, NULL::timestamp(3);
    RETURN;
  END IF;
  RETURN QUERY
    SELECT count(*)::bigint, max(a.created_at)::timestamp(3) FROM audit_logs a
    WHERE a.action = 'auth.sign-in-failed' AND a.target_id = p_user::text
      AND a.data ->> 'reason' = 'suspended'
      AND a.created_at >= timezone('UTC', p_since)
      AND a.created_at >= app_audit_floor(now());
END
$$;

-- F11: the same attempts by store day, inside the entry floor (finding 14).
CREATE OR REPLACE FUNCTION app_suspended_attempt_days(p_user uuid)
  RETURNS TABLE (day date, count bigint, last_at timestamp(3))
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF NOT app_can_read_account(p_user) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT app_store_date(a.created_at::timestamp(3)) AS day, count(*)::bigint, max(a.created_at)::timestamp(3)
    FROM audit_logs a
    WHERE a.action = 'auth.sign-in-failed' AND a.target_id = p_user::text
      AND a.data ->> 'reason' = 'suspended'
      AND a.created_at >= app_audit_floor(now())
    GROUP BY 1 ORDER BY 1 DESC
    LIMIT 400;
END
$$;

-- ---------------------------------------------------------------- the cleanup (§7.4)

CREATE OR REPLACE FUNCTION app_audit_retention(p_as_of timestamptz, p_limit int)
  RETURNS TABLE (removed int, cleared int, floor timestamp(3), network_floor timestamp(3))
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  v_at timestamptz := least(p_as_of, now());
  v_floor timestamp(3) := app_audit_floor(v_at);
  v_network timestamp(3) := app_audit_network_floor(v_at);
  v_removed int;
  v_cleared int;
BEGIN
  IF app_role() <> 'system' OR app_is_demo() THEN
    RAISE EXCEPTION 'permission denied: only the nightly cleanup removes audit entries'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5000 THEN
    RAISE EXCEPTION 'the batch is 1 to 5000 rows' USING ERRCODE = 'P0001', HINT = 'INVALID_INPUT';
  END IF;
  PERFORM set_config('foodz.audit_cleanup', 'on', true);
  DELETE FROM audit_logs WHERE id IN (
    SELECT a.id FROM audit_logs a WHERE a.created_at < v_floor ORDER BY a.created_at, a.id LIMIT p_limit);
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  UPDATE audit_logs SET ip = NULL, user_agent = NULL WHERE id IN (
    SELECT a.id FROM audit_logs a
    WHERE a.created_at < v_network AND (a.ip IS NOT NULL OR a.user_agent IS NOT NULL)
    ORDER BY a.created_at, a.id LIMIT p_limit);
  GET DIAGNOSTICS v_cleared = ROW_COUNT;
  PERFORM set_config('foodz.audit_cleanup', '', true);
  RETURN QUERY SELECT v_removed, v_cleared, v_floor, v_network;
END
$$;

REVOKE ALL ON FUNCTION app_partner_withdrawal(uuid, timestamptz), app_suspended_attempts(uuid, timestamptz),
  app_suspended_attempt_days(uuid), app_audit_retention(timestamptz, int) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_audit_floor(timestamptz), app_audit_network_floor(timestamptz),
      app_partner_withdrawal(uuid, timestamptz), app_suspended_attempts(uuid, timestamptz),
      app_suspended_attempt_days(uuid), app_audit_retention(timestamptz, int) TO foodz_app;
  END IF;
END
$$;

-- ---------------------------------------------------------------- F17's job runs (§2.7)

DO $$
BEGIN
  IF to_regclass('public.job_runs') IS NOT NULL
    AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'job_runs_job_check') THEN
    EXECUTE (
      SELECT format('ALTER TABLE job_runs DROP CONSTRAINT job_runs_job_check, ADD CONSTRAINT job_runs_job_check CHECK (%s)',
        regexp_replace(pg_get_constraintdef(c.oid), '^CHECK \((.*)\)$', '\1') || ' OR job = ''audit-retention''')
      FROM pg_constraint c WHERE c.conname = 'job_runs_job_check'
    );
  END IF;
END
$$;
