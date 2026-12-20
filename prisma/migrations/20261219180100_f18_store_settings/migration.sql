-- F18: store settings saved through one definer writer per change, and "Pause new orders"
-- (contract §2.2, §21.5, §21.6; brief §4.2). No versions, closures or pause-event tables: the
-- idempotency key of the last save sits on row 1 (store_last_key).

-- ---------------------------------------------------------------- columns

ALTER TABLE "site_settings"
  ADD COLUMN "store_version" integer NOT NULL DEFAULT 1,
  ADD COLUMN "store_last_key" uuid,
  ADD COLUMN "orders_paused_until" timestamp(3),
  ADD COLUMN "orders_paused_until_closing" boolean NOT NULL DEFAULT false,
  ADD COLUMN "orders_paused_at" timestamp(3);

-- ---------------------------------------------------------------- bounds (§1.7, §2.2)

ALTER TABLE "site_settings"
  ADD CONSTRAINT "site_settings_store_version_positive" CHECK ("store_version" >= 1),
  ADD CONSTRAINT "site_settings_store_name_length" CHECK (char_length("store_name") BETWEEN 1 AND 60),
  ADD CONSTRAINT "site_settings_address_length" CHECK (char_length("address_text") BETWEEN 1 AND 200),
  ADD CONSTRAINT "site_settings_point_range" CHECK ("lat" BETWEEN -90 AND 90 AND "lng" BETWEEN -180 AND 180),
  ADD CONSTRAINT "site_settings_radius_steps" CHECK (
    "delivery_radius_km" BETWEEN 1 AND 25 AND "delivery_radius_km" * 2 = round("delivery_radius_km" * 2)
  ),
  ADD CONSTRAINT "site_settings_base_fee_range" CHECK ("base_delivery_fee_cents" BETWEEN 0 AND 1500),
  ADD CONSTRAINT "site_settings_per_km_fee_range" CHECK ("per_km_fee_cents" BETWEEN 0 AND 300),
  ADD CONSTRAINT "site_settings_tax_range" CHECK ("tax_rate_bps" BETWEEN 0 AND 1500),
  -- The time zone changes only with a migration (U18, A273.2).
  ADD CONSTRAINT "site_settings_timezone_pinned" CHECK ("timezone" = 'America/New_York'),
  ADD CONSTRAINT "site_settings_pause_all_or_none" CHECK (
    ("orders_paused_until" IS NULL AND "orders_paused_at" IS NULL AND NOT "orders_paused_until_closing")
    OR ("orders_paused_until" IS NOT NULL AND "orders_paused_at" IS NOT NULL)
  );

-- ---------------------------------------------------------------- the point and `location` agree (finding 9)

CREATE OR REPLACE FUNCTION site_settings_location() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  NEW.location := ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326)::geography;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION site_settings_location() FROM PUBLIC;
CREATE TRIGGER "site_settings_location" BEFORE INSERT OR UPDATE OF "lat", "lng", "location" ON "site_settings"
  FOR EACH ROW EXECUTE FUNCTION site_settings_location();
UPDATE "site_settings" SET "lat" = "lat" WHERE "id" = 1;

-- ---------------------------------------------------------------- the store guard (§21.5 item 4)

-- The store columns move only from an owner session (migrations, the seed, test fixtures) or
-- from the owner's own functions, each naming what it may change: `save` (the values, with the
-- version moving on by one) or `pause` (only the pause). Content columns are untouched by it.
DO $migration$
DECLARE
  owner_name text := (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = 'public.site_settings'::regclass);
BEGIN
  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION site_settings_store_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = public
      AS $body$
    DECLARE
      flag text := coalesce(current_setting('foodz.store_write', true), '');
      values_moved boolean;
      version_moved boolean;
      pause_moved boolean;
    BEGIN
      IF session_user = %1$L THEN
        RETURN NEW;
      END IF;
      values_moved := (NEW.store_name, NEW.address_text, NEW.lat, NEW.lng, NEW.delivery_radius_km,
          NEW.base_delivery_fee_cents, NEW.per_km_fee_cents, NEW.tax_rate_bps, NEW.opening_hours, NEW.timezone)
        IS DISTINCT FROM (OLD.store_name, OLD.address_text, OLD.lat, OLD.lng, OLD.delivery_radius_km,
          OLD.base_delivery_fee_cents, OLD.per_km_fee_cents, OLD.tax_rate_bps, OLD.opening_hours, OLD.timezone);
      version_moved := (NEW.store_version, NEW.store_last_key) IS DISTINCT FROM (OLD.store_version, OLD.store_last_key);
      pause_moved := (NEW.orders_paused_until, NEW.orders_paused_until_closing, NEW.orders_paused_at)
        IS DISTINCT FROM (OLD.orders_paused_until, OLD.orders_paused_until_closing, OLD.orders_paused_at);
      IF NOT (values_moved OR version_moved OR pause_moved) THEN
        RETURN NEW;
      END IF;
      IF current_user = %1$L AND flag = 'save' AND NOT pause_moved
        AND NEW.store_version = OLD.store_version + 1 THEN
        RETURN NEW;
      END IF;
      IF current_user = %1$L AND flag = 'pause' AND NOT values_moved AND NOT version_moved THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'permission denied: store settings change only through their own functions'
        USING ERRCODE = 'insufficient_privilege';
    END
    $body$;
  $fn$, owner_name);
END
$migration$;
REVOKE ALL ON FUNCTION site_settings_store_guard() FROM PUBLIC;
CREATE TRIGGER "site_settings_store_guard" BEFORE UPDATE ON "site_settings"
  FOR EACH ROW EXECUTE FUNCTION site_settings_store_guard();

-- ---------------------------------------------------------------- writer and reader functions (§21.6)

-- A real, active ADMIN (two-factor, not banned, not deleted), never the demo admin.
CREATE OR REPLACE FUNCTION app_store_require_writer() RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF app_is_demo() THEN
    RAISE EXCEPTION 'store: DEMO_READ_ONLY' USING ERRCODE = 'P0001', HINT = 'DEMO_READ_ONLY';
  END IF;
  IF NOT app_is_active_admin(app_user_id()) THEN
    RAISE EXCEPTION 'permission denied: store settings' USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION app_store_orders_in_progress() RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  PERFORM app_store_require_writer();
  RETURN (SELECT count(*)::int FROM orders
    WHERE status IN ('PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'PICKED_UP'));
END
$$;

CREATE OR REPLACE FUNCTION app_store_bad_input(p_field text, p_why text) RETURNS void
  LANGUAGE plpgsql VOLATILE
  AS $$
BEGIN
  RAISE EXCEPTION 'store: INVALID_INPUT %: %', p_field, p_why USING ERRCODE = 'P0001', HINT = 'INVALID_INPUT';
END
$$;

-- One section's save (§9.3 step 5): the row lock, the key replay, the version check, the bounds,
-- a risky change without a code, the section's columns read from p_values by name, and the
-- version moved on by one. Ticks are checked in the service only (brief §4.2).
CREATE OR REPLACE FUNCTION app_store_settings_save(
  p_section text, p_values jsonb, p_base_version integer, p_key uuid, p_code_checked boolean
) RETURNS TABLE (version integer, server_now timestamp(3), replayed boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  s site_settings%ROWTYPE;
  v_name text;
  v_address text;
  v_lat float8;
  v_lng float8;
  v_radius float8;
  v_base integer;
  v_per_km integer;
  v_tax integer;
  v_hours jsonb;
  v_day text;
  v_range jsonb;
  v_moved_m float8;
BEGIN
  PERFORM app_store_require_writer();
  IF p_key IS NULL THEN
    PERFORM app_store_bad_input('key', 'missing');
  END IF;
  IF p_values IS NULL OR jsonb_typeof(p_values) <> 'object' THEN
    PERFORM app_store_bad_input('values', 'not an object');
  END IF;
  SELECT * INTO s FROM site_settings WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store settings are missing';
  END IF;
  IF s.store_last_key = p_key THEN
    RETURN QUERY SELECT s.store_version, app_now(), true;
    RETURN;
  END IF;
  IF s.store_version <> p_base_version THEN
    RAISE EXCEPTION 'store: STALE_VERSION' USING ERRCODE = 'P0001', HINT = 'STALE_VERSION';
  END IF;
  PERFORM set_config('foodz.store_write', 'save', true);

  CASE p_section
    WHEN 'kitchen' THEN
      v_name := p_values ->> 'storeName';
      v_address := p_values ->> 'addressText';
      v_lat := (p_values -> 'point' ->> 'lat')::float8;
      v_lng := (p_values -> 'point' ->> 'lng')::float8;
      IF v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 60 OR v_name ~ '[[:cntrl:]]' THEN
        PERFORM app_store_bad_input('storeName', 'length');
      END IF;
      IF v_address IS NULL OR char_length(v_address) NOT BETWEEN 1 AND 200 OR v_address ~ '[[:cntrl:]]' THEN
        PERFORM app_store_bad_input('addressText', 'length');
      END IF;
      IF v_lat IS NULL OR v_lng IS NULL OR v_lat NOT BETWEEN -90 AND 90 OR v_lng NOT BETWEEN -180 AND 180 THEN
        PERFORM app_store_bad_input('point', 'range');
      END IF;
      v_moved_m := ST_Distance(ST_SetSRID(ST_MakePoint(v_lng, v_lat), 4326)::geography,
        ST_SetSRID(ST_MakePoint(s.lng, s.lat), 4326)::geography);
      IF v_moved_m > 25000 THEN
        RAISE EXCEPTION 'store: MOVE_TOO_FAR' USING ERRCODE = 'P0001', HINT = 'MOVE_TOO_FAR';
      END IF;
      IF (v_address IS DISTINCT FROM s.address_text OR v_lat IS DISTINCT FROM s.lat OR v_lng IS DISTINCT FROM s.lng)
        AND NOT coalesce(p_code_checked, false) THEN
        RAISE EXCEPTION 'store: STEP_UP_REQUIRED' USING ERRCODE = 'P0001', HINT = 'STEP_UP_REQUIRED';
      END IF;
      UPDATE site_settings SET store_name = v_name, address_text = v_address, lat = v_lat, lng = v_lng,
        store_version = s.store_version + 1, store_last_key = p_key
      WHERE id = 1;
    WHEN 'delivery' THEN
      v_radius := (p_values ->> 'deliveryRadiusKm')::float8;
      v_base := (p_values ->> 'baseDeliveryFeeCents')::integer;
      v_per_km := (p_values ->> 'perKmFeeCents')::integer;
      IF v_radius IS NULL OR v_radius NOT BETWEEN 1 AND 25 OR v_radius * 2 <> round(v_radius * 2) THEN
        PERFORM app_store_bad_input('deliveryRadiusKm', 'range');
      END IF;
      IF v_base IS NULL OR v_base NOT BETWEEN 0 AND 1500 THEN
        PERFORM app_store_bad_input('baseDeliveryFeeCents', 'range');
      END IF;
      IF v_per_km IS NULL OR v_per_km NOT BETWEEN 0 AND 300 THEN
        PERFORM app_store_bad_input('perKmFeeCents', 'range');
      END IF;
      IF (v_radius, v_base, v_per_km) IS DISTINCT FROM (s.delivery_radius_km, s.base_delivery_fee_cents, s.per_km_fee_cents)
        AND NOT coalesce(p_code_checked, false) THEN
        RAISE EXCEPTION 'store: STEP_UP_REQUIRED' USING ERRCODE = 'P0001', HINT = 'STEP_UP_REQUIRED';
      END IF;
      UPDATE site_settings SET delivery_radius_km = v_radius, base_delivery_fee_cents = v_base,
        per_km_fee_cents = v_per_km, store_version = s.store_version + 1, store_last_key = p_key
      WHERE id = 1;
    WHEN 'tax' THEN
      v_tax := (p_values ->> 'taxRateBps')::integer;
      IF v_tax IS NULL OR v_tax NOT BETWEEN 0 AND 1500 THEN
        PERFORM app_store_bad_input('taxRateBps', 'range');
      END IF;
      IF v_tax IS DISTINCT FROM s.tax_rate_bps AND NOT coalesce(p_code_checked, false) THEN
        RAISE EXCEPTION 'store: STEP_UP_REQUIRED' USING ERRCODE = 'P0001', HINT = 'STEP_UP_REQUIRED';
      END IF;
      UPDATE site_settings SET tax_rate_bps = v_tax, store_version = s.store_version + 1, store_last_key = p_key
      WHERE id = 1;
    WHEN 'hours' THEN
      v_hours := p_values -> 'openingHours';
      IF v_hours IS NULL OR jsonb_typeof(v_hours) <> 'object' THEN
        PERFORM app_store_bad_input('openingHours', 'not an object');
      END IF;
      FOR v_day, v_range IN SELECT * FROM jsonb_each(v_hours) LOOP
        IF v_day NOT IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun') THEN
          PERFORM app_store_bad_input('openingHours', 'unknown day');
        END IF;
        IF jsonb_typeof(v_range) <> 'null' AND NOT (
          jsonb_typeof(v_range) = 'object'
          AND (v_range ->> 'open') ~ '^([01][0-9]|2[0-3]):(00|15|30|45)$'
          AND (v_range ->> 'close') ~ '^([01][0-9]|2[0-3]):(00|15|30|45)$'
          AND (SELECT count(*) FROM jsonb_object_keys(v_range)) = 2
        ) THEN
          PERFORM app_store_bad_input('openingHours', 'quarter hours');
        END IF;
      END LOOP;
      UPDATE site_settings SET opening_hours = v_hours, store_version = s.store_version + 1, store_last_key = p_key
      WHERE id = 1;
    ELSE
      PERFORM app_store_bad_input('section', 'unknown');
  END CASE;

  RETURN QUERY SELECT s.store_version + 1, app_now(), false;
END
$$;

-- Pause new orders until p_until (§11). The service works out the end from the opening hours
-- (the rule lives in TS); the function checks who, that no pause is running, and the shape.
CREATE OR REPLACE FUNCTION app_store_pause(p_until timestamptz, p_until_closing boolean)
  RETURNS TABLE (until timestamp(3), server_now timestamp(3))
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  s site_settings%ROWTYPE;
  v_until timestamp(3) := timezone('UTC', p_until)::timestamp(3);
BEGIN
  PERFORM app_store_require_writer();
  SELECT * INTO s FROM site_settings WHERE id = 1 FOR UPDATE;
  IF s.orders_paused_until IS NOT NULL AND s.orders_paused_until > app_now() THEN
    RAISE EXCEPTION 'store: INVALID_STATE already paused' USING ERRCODE = 'P0001', HINT = 'INVALID_STATE';
  END IF;
  IF v_until IS NULL OR v_until <= app_now() OR v_until > app_now() + interval '1 day' THEN
    PERFORM app_store_bad_input('until', 'range');
  END IF;
  PERFORM set_config('foodz.store_write', 'pause', true);
  UPDATE site_settings SET orders_paused_until = v_until,
    orders_paused_until_closing = coalesce(p_until_closing, false), orders_paused_at = app_now()
  WHERE id = 1;
  RETURN QUERY SELECT v_until, app_now();
END
$$;

-- Take new orders again now.
CREATE OR REPLACE FUNCTION app_store_resume()
  RETURNS TABLE (paused_until timestamp(3), server_now timestamp(3))
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  s site_settings%ROWTYPE;
BEGIN
  PERFORM app_store_require_writer();
  SELECT * INTO s FROM site_settings WHERE id = 1 FOR UPDATE;
  IF s.orders_paused_until IS NULL OR s.orders_paused_until <= app_now() THEN
    RAISE EXCEPTION 'store: INVALID_STATE not paused' USING ERRCODE = 'P0001', HINT = 'INVALID_STATE';
  END IF;
  PERFORM set_config('foodz.store_write', 'pause', true);
  UPDATE site_settings SET orders_paused_until = NULL, orders_paused_until_closing = false,
    orders_paused_at = NULL
  WHERE id = 1;
  RETURN QUERY SELECT s.orders_paused_until, app_now();
END
$$;

REVOKE ALL ON FUNCTION app_store_require_writer(), app_store_orders_in_progress(),
  app_store_bad_input(text, text), app_store_settings_save(text, jsonb, integer, uuid, boolean),
  app_store_pause(timestamptz, boolean), app_store_resume() FROM PUBLIC;

-- ---------------------------------------------------------------- grants

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    -- Row 1 stays readable by every reader; only the functions above write the store columns.
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "site_settings" FROM foodz_app;
    GRANT EXECUTE ON FUNCTION app_store_orders_in_progress(),
      app_store_settings_save(text, jsonb, integer, uuid, boolean),
      app_store_pause(timestamptz, boolean), app_store_resume() TO foodz_app;
  END IF;
END
$$;
