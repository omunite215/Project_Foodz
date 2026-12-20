-- F19 (F15 I10): the support cases' and the reviews' histories break a tie between two steps
-- recorded at the same instant by insert order, as the inbox's do (F15 L7), not by random ids.
-- Rows are written by the definer functions only, as before.
--
-- F19 2.2: the database clock can step back between two transactions (a virtual machine that
-- resyncs its time), so the newest step is picked by insert order alone, never by its time:
-- a case's and a review's here, a dish's and the inbox's at the end. Lists keep their order.

ALTER TABLE "case_events" ADD COLUMN "seq" BIGSERIAL NOT NULL;
DROP INDEX IF EXISTS "case_events_case_idx";
CREATE INDEX "case_events_case_idx" ON "case_events" ("case_id", "created_at", "seq");

ALTER TABLE "review_events" ADD COLUMN "seq" BIGSERIAL NOT NULL;
DROP INDEX IF EXISTS "review_events_review_idx";
CREATE INDEX "review_events_review_idx" ON "review_events" ("review_id", "created_at" DESC, "seq" DESC);

CREATE OR REPLACE FUNCTION app_case_changed(c uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'changed', 'caseId', s.id, 'status', s.status, 'version', s.version,
      'latest', (SELECT jsonb_build_object('type', e.type, 'actorKind', e.actor_kind,
        'actorName', CASE WHEN app_is_case_staff() THEN e.actor_name END,
        'at', e.created_at) FROM case_events e WHERE e.case_id = c ORDER BY e.seq DESC LIMIT 1))
    FROM support_cases s WHERE s.id = c
  $$;

CREATE OR REPLACE FUNCTION app_review_stale(target uuid, current_version integer) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', CASE WHEN e.actor_kind = 'author' THEN 'changed' ELSE 'stale' END,
      'latestVersion', current_version, 'step', e.kind, 'by', e.actor_name, 'at', app_iso(e.created_at))
    FROM review_events e WHERE e.review_id = target
    ORDER BY e.seq DESC LIMIT 1
  $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    REVOKE ALL ON SEQUENCE "case_events_seq_seq", "review_events_seq_seq" FROM foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON SEQUENCE "case_events_seq_seq", "review_events_seq_seq" FROM foodz_readonly;
  END IF;
END
$$;

-- ---------------------------------------------------------------- the newest step, by insert order

-- As 20261208120100_f12_5_menu_admin, with the newest dish event picked by seq alone.
CREATE OR REPLACE FUNCTION app_dish_latest(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('kind', e.kind, 'actorId', e.actor_id, 'actorName', e.actor_name,
      'actorRole', e.actor_role, 'actorKind', e.actor_kind, 'at', app_iso(e.at), 'version', m.version,
      'state', app_dish_state_of(m), 'priceCents', m.price_cents)
    FROM menu_items m
    LEFT JOIN LATERAL (SELECT * FROM menu_item_events x WHERE x.menu_item_id = m.id
      ORDER BY x.seq DESC LIMIT 1) e ON true
    WHERE m.id = target
  $$;

-- As 20261208120100_f12_5_menu_admin, with the reason of the newest "hidden" step picked by seq alone.
CREATE OR REPLACE FUNCTION app_undo_dish(target uuid, undo_seconds integer DEFAULT 10) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  e menu_item_events%ROWTYPE;
  d menu_items%ROWTYPE;
  mo menu_orders%ROWTYPE;
  st text;
  step text;
  result text;
  ids uuid[];
  r record;
  idx integer;
  batch integer;
  made uuid;
  c "Cuisine";
  missing jsonb;
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  SELECT * INTO e FROM menu_item_events WHERE id = target;
  IF NOT FOUND OR e.kind NOT IN ('put-on', 'hidden', 'put-back', 'price-changed', 'photo-removed', 'moved',
    'sold-out', 'back-on') THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF e.actor_id IS DISTINCT FROM app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'not-yours');
  END IF;
  step := CASE e.kind WHEN 'price-changed' THEN 'price' ELSE e.kind END;
  -- Each step keeps its own permission: the price and the kitchen's switch from here are the admin's.
  IF step = 'price' AND app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'price-not-allowed', 'step', step);
  END IF;
  IF step IN ('sold-out', 'back-on') AND app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed', 'step', step);
  END IF;
  -- Undoing a hide puts the dish on the menu: put back's locks, in the same order.
  IF e.kind = 'hidden' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('menu:specials', 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('menu:size', 0));
  END IF;
  IF e.kind = 'moved' THEN
    c := (e.changes ->> 'cuisine')::"Cuisine";
    PERFORM 1 FROM menu_items WHERE cuisine = c AND on_menu ORDER BY id FOR UPDATE;
  END IF;
  SELECT * INTO d FROM menu_items WHERE id = e.menu_item_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM menu_item_events WHERE undo_of = target) THEN
    RETURN coalesce(app_dish_brief(d.id), '{}') || jsonb_build_object('outcome', 'replayed', 'step', step,
      'undone', target);
  END IF;
  IF e.undo_until IS NULL OR now_ > e.undo_until THEN
    RETURN jsonb_build_object('outcome', 'window-over');
  END IF;
  st := app_dish_state_of(d);
  IF e.kind IN ('put-on', 'hidden', 'put-back') THEN
    SELECT * INTO mo FROM menu_orders WHERE cuisine = d.cuisine FOR UPDATE;
  ELSIF e.kind = 'moved' THEN
    SELECT * INTO mo FROM menu_orders WHERE cuisine = c FOR UPDATE;
  END IF;

  IF e.kind IN ('put-on', 'put-back') THEN
    IF st <> 'on' THEN
      RETURN jsonb_build_object('outcome', 'state', 'state', st, 'step', step, 'latest', app_dish_latest(d.id));
    END IF;
    -- A first put on goes back to a draft, unless something came to depend on the dish meanwhile
    -- (a campaign may feature a hidden dish, never a draft).
    IF e.kind = 'put-on' AND coalesce((e.changes ->> 'first')::boolean, false)
      AND d.is_available AND d.sold_out_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM order_items WHERE menu_item_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM favorites WHERE menu_item_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM reviews WHERE menu_item_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM menu_item_old_slugs WHERE menu_item_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM "_CampaignToMenuItem" l WHERE l."B" = d.id) THEN
      UPDATE menu_items SET published_at = NULL, on_menu_since = NULL, updated_at = now_ WHERE id = d.id
      RETURNING * INTO d;
      result := 'draft';
    ELSE
      UPDATE menu_items SET hidden_at = now_, hidden_by = app_user_id(), on_menu_since = NULL, updated_at = now_,
        hidden_reason = CASE WHEN e.kind = 'put-back' THEN (SELECT x.changes ->> 'reason' FROM menu_item_events x
          WHERE x.menu_item_id = d.id AND x.kind = 'hidden' ORDER BY x.seq DESC LIMIT 1) END
      WHERE id = d.id
      RETURNING * INTO d;
      result := 'hidden';
    END IF;
    UPDATE menu_orders SET version = version + 1, updated_by = app_user_id(), updated_at = now_
    WHERE cuisine = d.cuisine RETURNING * INTO mo;
  ELSIF e.kind = 'hidden' THEN
    IF st <> 'hidden' THEN
      RETURN jsonb_build_object('outcome', 'state', 'state', st, 'step', step, 'latest', app_dish_latest(d.id));
    END IF;
    IF (SELECT count(*) FROM menu_items WHERE on_menu) >= 100 THEN
      RETURN jsonb_build_object('outcome', 'menu-full', 'limit', 'menu');
    END IF;
    -- A save while it was hidden may have left it unready (a photo without a credit), and another
    -- special may have taken its place: the same rules as put back.
    missing := app_dish_missing(d);
    IF jsonb_array_length(missing) > 0 THEN
      RETURN jsonb_build_object('outcome', 'not-ready', 'step', step, 'missing', missing);
    END IF;
    UPDATE menu_items SET hidden_at = NULL, hidden_by = NULL, hidden_reason = NULL, on_menu_since = now_,
      "position" = app_dish_end_position(d.cuisine, d.id), updated_at = now_
    WHERE id = d.id
    RETURNING * INTO d;
    result := 'on';
    UPDATE menu_orders SET version = version + 1, updated_by = app_user_id(), updated_at = now_
    WHERE cuisine = d.cuisine RETURNING * INTO mo;
  ELSIF e.kind = 'price-changed' THEN
    IF d.price_cents IS DISTINCT FROM (e.changes ->> 'to')::integer THEN
      RETURN jsonb_build_object('outcome', 'changed', 'step', step, 'latest', app_dish_latest(d.id));
    END IF;
    UPDATE menu_items SET price_cents = (e.changes ->> 'from')::integer, edited_at = now_,
      updated_by = app_user_id(), updated_at = now_
    WHERE id = d.id
    RETURNING * INTO d;
    result := st;
  ELSIF e.kind = 'photo-removed' THEN
    IF d.version <> e.version THEN
      RETURN jsonb_build_object('outcome', 'stale', 'step', step, 'latest', app_dish_latest(d.id));
    END IF;
    -- Every photo the same save removed comes back to its old place.
    SELECT count(*) INTO batch FROM menu_item_events x
    WHERE x.menu_item_id = d.id AND x.kind = 'photo-removed' AND x.version = e.version;
    ids := ARRAY(SELECT id FROM menu_item_photos WHERE menu_item_id = d.id AND removed_at IS NULL ORDER BY "position");
    IF cardinality(ids) + batch > 6 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'step', step, 'problems', jsonb_build_array(
        jsonb_build_object('field', 'photos', 'code', 'TOO_MANY_PHOTOS')));
    END IF;
    FOR r IN SELECT (x.changes ->> 'photoId')::uuid AS pid, (x.changes ->> 'position')::integer AS pos
      FROM menu_item_events x
      JOIN menu_item_photos ph ON ph.id = (x.changes ->> 'photoId')::uuid AND ph.file_deleted_at IS NULL
      WHERE x.menu_item_id = d.id AND x.kind = 'photo-removed' AND x.version = e.version
      ORDER BY 2 LOOP
      idx := least(greatest(r.pos, 1), cardinality(ids) + 1);
      ids := ids[1:idx - 1] || r.pid || ids[idx:];
    END LOOP;
    UPDATE menu_item_photos ph SET "position" = o.n, removed_at = NULL, removed_by = NULL
    FROM unnest(ids) WITH ORDINALITY AS o(id, n) WHERE ph.id = o.id;
    PERFORM app_dish_sync_images(d.id);
    UPDATE menu_items SET version = version + 1, edited_at = now_, updated_by = app_user_id(), updated_at = now_
    WHERE id = d.id
    RETURNING * INTO d;
    result := st;
  ELSIF e.kind IN ('sold-out', 'back-on') THEN
    -- The opposite of the switch, unless the kitchen changed it again since.
    IF d.is_available IS DISTINCT FROM (e.kind = 'back-on') OR EXISTS (SELECT 1 FROM menu_item_events x
      WHERE x.menu_item_id = d.id AND x.id <> e.id AND x.at >= e.at
        AND (x.kind IN ('sold-out', 'back-on') OR (x.kind = 'undone' AND x.changes ->> 'step' IN ('sold-out', 'back-on'))))
    THEN
      RETURN jsonb_build_object('outcome', 'changed', 'step', step, 'latest', app_dish_latest(d.id));
    END IF;
    PERFORM set_config('foodz.availability_undoing', 'on', true);
    IF e.kind = 'sold-out' THEN
      UPDATE menu_items SET is_available = true, sold_out_at = NULL, sold_out_by = NULL, updated_at = now_
      WHERE id = d.id
      RETURNING * INTO d;
    ELSE
      UPDATE menu_items SET is_available = false,
        sold_out_at = coalesce(((e.changes ->> 'soldOutAt')::timestamptz AT TIME ZONE 'UTC')::timestamp(3), now_),
        sold_out_by = CASE WHEN e.changes ->> 'soldOutBy' IS NOT NULL THEN (e.changes ->> 'soldOutBy')::uuid
          ELSE app_user_id() END,
        updated_at = now_
      WHERE id = d.id
      RETURNING * INTO d;
    END IF;
    PERFORM set_config('foodz.availability_undoing', '', true);
    result := st;
  ELSE
    IF mo.version IS DISTINCT FROM (e.changes ->> 'orderVersion')::integer THEN
      RETURN jsonb_build_object('outcome', 'stale-order', 'step', step, 'cuisine', c, 'version', mo.version,
        'byId', mo.updated_by, 'byName', (SELECT n.name FROM app_staff_names(ARRAY[mo.updated_by]) n),
        'at', app_iso(mo.updated_at));
    END IF;
    FOR r IN SELECT x.menu_item_id AS id, (x.changes ->> 'from')::integer AS pos FROM menu_item_events x
      WHERE x.kind = 'moved' AND x.changes ->> 'cuisine' = c::text
        AND (x.changes ->> 'orderVersion')::integer = mo.version LOOP
      UPDATE menu_items SET "position" = r.pos, updated_at = now_ WHERE id = r.id AND cuisine = c AND on_menu;
    END LOOP;
    UPDATE menu_orders SET version = version + 1, updated_by = app_user_id(), updated_at = now_
    WHERE cuisine = c RETURNING * INTO mo;
    result := st;
  END IF;

  made := app_dish_event(d.id, 'undone', d.version, jsonb_build_object('step', step, 'of', target,
    'result', result), NULL, target);
  RETURN coalesce(app_dish_brief(d.id), '{}') || jsonb_build_object('outcome', 'done', 'eventId', made,
    'step', step, 'result', result, 'orderVersion', mo.version, 'undone', target, 'changes', e.changes);
END
$$;

-- As 20261219150300_f15_security_fixes, with the inbox's newest step picked by seq alone.
CREATE OR REPLACE FUNCTION app_contact_stale(target uuid, current_version integer) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'stale', 'latestVersion', current_version,
      'step', e.kind, 'by', e.actor_name, 'at', app_iso(e.created_at))
    FROM contact_events e WHERE e.message_id = target
    ORDER BY e.seq DESC LIMIT 1
  $$;

-- The campaigns' and the coupons' newest step (a refused quick action's and a stale form's
-- words) by insert order as well: their ids are random, and their time can step back.
ALTER TABLE "campaign_events" ADD COLUMN "seq" BIGSERIAL NOT NULL;
ALTER TABLE "coupon_events" ADD COLUMN "seq" BIGSERIAL NOT NULL;

-- As 20261130120000_f12_promotions, with the newest step picked by seq alone.
CREATE OR REPLACE FUNCTION app_campaign_latest(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('kind', e.kind, 'actorId', e.actor_id, 'actorName', e.actor_name,
      'actorRole', e.actor_role, 'actorKind', e.actor_kind, 'at', app_iso(e.at), 'data', e.data)
    FROM campaign_events e WHERE e.campaign_id = target ORDER BY e.seq DESC LIMIT 1
  $$;

-- As 20261130120000_f12_promotions, with the newest step picked by seq alone.
CREATE OR REPLACE FUNCTION app_coupon_latest(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('kind', e.kind, 'actorId', e.actor_id, 'actorName', e.actor_name,
      'actorRole', e.actor_role, 'actorKind', e.actor_kind, 'at', app_iso(e.at), 'changes', e.changes,
      'version', e.version)
    FROM coupon_events e WHERE e.coupon_id = target ORDER BY e.seq DESC LIMIT 1
  $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    REVOKE ALL ON SEQUENCE "campaign_events_seq_seq", "coupon_events_seq_seq" FROM foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON SEQUENCE "campaign_events_seq_seq", "coupon_events_seq_seq" FROM foodz_readonly;
  END IF;
END
$$;
