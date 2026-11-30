-- F12: campaigns and coupons. The campaign record gains drafts, a publish time, pause and early
-- end, a content version and a schedule version; its history and the coupon history are
-- append-only tables. Every campaign and coupon write goes through a SECURITY DEFINER function:
-- the app role reads these tables under row-level security and writes only a coupon's use count.

-- ---------------------------------------------------------------- helpers

-- Zone-less instants are UTC; inside jsonb they always carry the Z.
CREATE OR REPLACE FUNCTION app_iso(ts timestamp(3)) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT to_char(ts, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;

-- An ISO instant from a payload, as the zone-less UTC timestamp the tables store.
CREATE OR REPLACE FUNCTION app_utc(value text) RETURNS timestamp(3)
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT CASE WHEN nullif(value, '') IS NULL THEN NULL
    ELSE (value::timestamptz AT TIME ZONE 'UTC')::timestamp(3) END $$;

-- ---------------------------------------------------------------- campaigns: columns

ALTER TABLE "campaigns"
  ADD COLUMN "published_at" TIMESTAMP(3),
  ADD COLUMN "first_live_at" TIMESTAMP(3),
  ADD COLUMN "end_recorded_at" TIMESTAMP(3),
  ADD COLUMN "paused_at" TIMESTAMP(3),
  ADD COLUMN "paused_by" UUID,
  ADD COLUMN "ended_early_at" TIMESTAMP(3),
  ADD COLUMN "ended_by" UUID,
  ADD COLUMN "image_upload_id" UUID,
  ADD COLUMN "image_url" TEXT,
  ADD COLUMN "image_alt" TEXT,
  ADD COLUMN "image_decorative" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "schedule_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "created_by" UUID,
  ADD COLUMN "updated_by" UUID;
ALTER TABLE "campaigns" ALTER COLUMN "starts_at" DROP NOT NULL, ALTER COLUMN "ends_at" DROP NOT NULL;

ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_paused_by_fkey"
  FOREIGN KEY ("paused_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_ended_by_fkey"
  FOREIGN KEY ("ended_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_updated_by_fkey"
  FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_image_upload_id_fkey"
  FOREIGN KEY ("image_upload_id") REFERENCES "uploads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------- history tables

CREATE TABLE "campaign_versions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "campaign_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "placement" "CampaignPlacement" NOT NULL,
  "title" TEXT NOT NULL,
  "subtitle" TEXT,
  "coupon_id" UUID,
  "dish_ids" UUID[] NOT NULL DEFAULT '{}',
  "image_upload_id" UUID,
  "image_url" TEXT,
  "image_alt" TEXT,
  "image_decorative" BOOLEAN NOT NULL DEFAULT false,
  "cta_label" TEXT,
  "cta_href" TEXT,
  "starts_at" TIMESTAMP(3),
  "ends_at" TIMESTAMP(3),
  "priority" INTEGER NOT NULL,
  "changed_fields" TEXT[] NOT NULL DEFAULT '{}',
  "restored_from" INTEGER,
  "duplicated_from" UUID,
  "actor_kind" TEXT NOT NULL,
  "actor_id" UUID,
  "actor_name" TEXT NOT NULL,
  "actor_role" TEXT NOT NULL,
  "idempotency_key" UUID,
  "at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "campaign_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "campaign_versions_kind" CHECK ("kind" IN ('created', 'saved', 'duplicated', 'seeded')),
  CONSTRAINT "campaign_versions_actor" CHECK ("actor_kind" IN ('staff', 'seed')),
  CONSTRAINT "campaign_versions_fields" CHECK ("changed_fields" <@ ARRAY['title', 'subtitle', 'code', 'dishes',
    'picture', 'button', 'schedule', 'order']::text[])
);
CREATE UNIQUE INDEX "campaign_versions_campaign_version_key" ON "campaign_versions"("campaign_id", "version");
CREATE UNIQUE INDEX "campaign_versions_idempotency_key_key" ON "campaign_versions"("idempotency_key");
CREATE INDEX "campaign_versions_coupon_idx" ON "campaign_versions"("coupon_id") WHERE "coupon_id" IS NOT NULL;
ALTER TABLE "campaign_versions" ADD CONSTRAINT "campaign_versions_campaign_id_fkey"
  FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "campaign_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "campaign_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "schedule_version" INTEGER NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" UUID,
  "actor_name" TEXT NOT NULL,
  "actor_role" TEXT NOT NULL,
  "data" JSONB NOT NULL DEFAULT '{}',
  "undo_until" TIMESTAMP(3),
  "undo_of" UUID,
  "idempotency_key" UUID,
  "at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "campaign_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "campaign_events_kind" CHECK ("kind" IN ('scheduled', 'rescheduled', 'went-live-now', 'started',
    'paused', 'resumed', 'ended-early', 'ended', 'order-changed', 'undone')),
  CONSTRAINT "campaign_events_actor" CHECK ("actor_kind" IN ('staff', 'system'))
);
CREATE INDEX "campaign_events_campaign_idx" ON "campaign_events"("campaign_id", "at");
CREATE UNIQUE INDEX "campaign_events_undo_of_key" ON "campaign_events"("undo_of");
CREATE UNIQUE INDEX "campaign_events_idempotency_key_key" ON "campaign_events"("idempotency_key");
CREATE UNIQUE INDEX "campaign_events_started_once" ON "campaign_events"("campaign_id") WHERE "kind" = 'started';
CREATE UNIQUE INDEX "campaign_events_ended_once" ON "campaign_events"("campaign_id") WHERE "kind" = 'ended';
ALTER TABLE "campaign_events" ADD CONSTRAINT "campaign_events_campaign_id_fkey"
  FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "campaign_events" ADD CONSTRAINT "campaign_events_undo_of_fkey"
  FOREIGN KEY ("undo_of") REFERENCES "campaign_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------- campaigns: backfill (Z1.3)

UPDATE "campaigns" SET
  "published_at" = "created_at",
  "first_live_at" = CASE WHEN "starts_at" <= app_now() THEN "starts_at" END,
  "end_recorded_at" = CASE WHEN "ends_at" <= app_now() THEN "ends_at" END,
  "paused_at" = CASE WHEN NOT "is_active" THEN "updated_at" END,
  "image_url" = CASE WHEN "image_key" ~ '^(/(?![/\\])|https://)[^[:space:][:cntrl:]]+$'
    AND length("image_key") <= 2048 THEN "image_key" END,
  "version" = 1,
  "schedule_version" = 1;

-- A picture kept from before had no description; it counts as decorative until edited.
UPDATE "campaigns" SET "image_decorative" = true WHERE "image_url" IS NOT NULL;

-- ---------------------------------------------------------------- campaigns: order (A107.3)

-- Each placement's campaigns renumbered to multiples of 1024 in today's order, highest first, so
-- a move can land between two neighbours without touching anyone else.
CREATE OR REPLACE FUNCTION app_respace_priorities(target "CampaignPlacement") RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  UPDATE campaigns c SET priority = r.spaced
  FROM (
    SELECT id, (count(*) OVER () - row_number() OVER (ORDER BY priority DESC, ends_at ASC NULLS LAST, id ASC) + 1)
      * 1024 AS spaced
    FROM campaigns WHERE placement = target
  ) r
  WHERE c.id = r.id AND c.priority IS DISTINCT FROM r.spaced;
END
$$;

SELECT app_respace_priorities(p) FROM unnest(enum_range(NULL::"CampaignPlacement")) p;

-- Version 1 of every existing campaign, as the seed made it.
INSERT INTO "campaign_versions" ("campaign_id", "version", "kind", "placement", "title", "subtitle", "coupon_id",
  "dish_ids", "image_url", "image_decorative", "cta_label", "cta_href", "starts_at", "ends_at", "priority",
  "actor_kind", "actor_name", "actor_role", "at")
SELECT c.id, 1, 'seeded', c.placement, c.title, c.subtitle, c.coupon_id,
  coalesce((SELECT array_agg(l."B" ORDER BY l."B") FROM "_CampaignToMenuItem" l WHERE l."A" = c.id), '{}'),
  c.image_url, c.image_decorative, c.cta_label, c.cta_href, c.starts_at, c.ends_at, c.priority,
  'seed', 'the seed', 'seed', c.created_at
FROM "campaigns" c;


-- ---------------------------------------------------------------- campaigns: what was dropped

DROP INDEX "campaigns_placement_is_active_starts_at_ends_at_idx";
ALTER TABLE "campaigns" DROP COLUMN "is_active", DROP COLUMN "image_key";
CREATE INDEX "campaigns_published_window_idx" ON "campaigns"("placement", "starts_at", "ends_at")
  WHERE "published_at" IS NOT NULL;

-- ---------------------------------------------------------------- campaigns: checks

ALTER TABLE "campaigns"
  ADD CONSTRAINT "campaigns_published_schedule" CHECK ("published_at" IS NULL
    OR ("starts_at" IS NOT NULL AND "ends_at" IS NOT NULL)),
  ADD CONSTRAINT "campaigns_window" CHECK ("starts_at" IS NULL OR "ends_at" IS NULL
    OR ("ends_at" >= "starts_at" + interval '15 minutes' AND "ends_at" <= "starts_at" + interval '1 year 1 day')),
  ADD CONSTRAINT "campaigns_picture" CHECK (NOT ("image_upload_id" IS NOT NULL AND "image_url" IS NOT NULL)
    AND (("image_upload_id" IS NULL AND "image_url" IS NULL)
      = ("image_alt" IS NULL AND NOT "image_decorative"))
    AND NOT ("image_alt" IS NOT NULL AND "image_decorative")
    AND ("image_alt" IS NULL OR char_length("image_alt") BETWEEN 1 AND 125)),
  ADD CONSTRAINT "campaigns_button" CHECK (("cta_label" IS NULL) = ("cta_href" IS NULL)
    AND ("cta_label" IS NULL OR char_length("cta_label") BETWEEN 1 AND 24));
ALTER TABLE "campaigns"
  ADD CONSTRAINT "campaigns_image_url" CHECK ("image_url" IS NULL
    OR ("image_url" ~ '^(/(?![/\\])|https://)[^[:space:][:cntrl:]]+$' AND length("image_url") <= 2048)) NOT VALID,
  ADD CONSTRAINT "campaigns_cta_href" CHECK ("cta_href" IS NULL
    OR ("cta_href" ~ '^/(?![/\\])[^[:space:][:cntrl:]]*$' AND length("cta_href") <= 200)) NOT VALID,
  ADD CONSTRAINT "campaigns_text" CHECK (char_length("title") BETWEEN 1 AND 60
    AND ("subtitle" IS NULL OR char_length("subtitle")
      <= CASE WHEN "placement" = 'ANNOUNCEMENT_BAR' THEN 100 ELSE 160 END)) NOT VALID;

-- ---------------------------------------------------------------- campaigns: status (Z1.1)

CREATE OR REPLACE FUNCTION app_campaign_status(c campaigns, at timestamp(3)) RETURNS text
  LANGUAGE sql STABLE
  AS $$
    SELECT CASE
      WHEN c.published_at IS NULL THEN 'draft'
      WHEN c.ended_early_at IS NOT NULL OR c.ends_at <= at THEN 'ended'
      WHEN c.paused_at IS NOT NULL THEN 'paused'
      WHEN c.starts_at > at THEN 'scheduled'
      ELSE 'live' END
  $$;

-- ---------------------------------------------------------------- coupons: columns (Z7)

ALTER TABLE "coupons"
  ADD COLUMN "first_order_only" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "created_by" UUID,
  ADD COLUMN "updated_by" UUID,
  ADD COLUMN "disabled_at" TIMESTAMP(3),
  ADD COLUMN "disabled_by" UUID;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_updated_by_fkey"
  FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_disabled_by_fkey"
  FOREIGN KEY ("disabled_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "coupons"
  ADD CONSTRAINT "coupons_first_order" CHECK (NOT "first_order_only" OR "per_user_limit" = 1);
-- Z7.4, for public codes only: store credit and personal codes keep F10's own rules.
ALTER TABLE "coupons"
  ADD CONSTRAINT "coupons_public_terms" CHECK ("is_store_credit" OR "owner_user_id" IS NOT NULL OR (
    CASE "type"
      WHEN 'PERCENT' THEN "value" BETWEEN 1 AND 100 AND ("value" < 50 OR "max_discount_cents" IS NOT NULL)
      WHEN 'FIXED' THEN "value" BETWEEN 50 AND 10000
      ELSE "value" = 0 END
    AND "min_subtotal_cents" BETWEEN 0 AND 50000
    AND ("max_discount_cents" IS NULL OR "max_discount_cents" BETWEEN 50 AND 50000)
    AND ("usage_limit" IS NULL OR "usage_limit" >= 1)
    AND ("per_user_limit" IS NULL OR "per_user_limit" >= 1)
    AND ("usage_limit" IS NULL OR "per_user_limit" IS NULL OR "per_user_limit" <= "usage_limit"))) NOT VALID;

CREATE INDEX "coupon_redemptions_coupon_created_idx" ON "coupon_redemptions"("coupon_id", "created_at");
-- R10: whether a customer has a counted order (placed or paid, not cancelled or failed).
CREATE INDEX "orders_counted_by_user_idx" ON "orders"("user_id")
  WHERE "placed_at" IS NOT NULL AND "status" NOT IN ('CANCELLED', 'FAILED');

CREATE OR REPLACE FUNCTION app_coupon_status(c coupons, at timestamp(3)) RETURNS text
  LANGUAGE sql STABLE
  AS $$
    SELECT CASE
      WHEN c.ends_at IS NOT NULL AND c.ends_at <= at THEN 'ended'
      WHEN NOT c.is_active THEN 'off'
      WHEN c.usage_limit IS NOT NULL AND c.used_count >= c.usage_limit THEN 'used-up'
      WHEN c.starts_at > at THEN 'scheduled'
      ELSE 'on' END
  $$;

-- The terms a coupon's history compares, as the browser and the audit name them.
CREATE OR REPLACE FUNCTION app_coupon_terms(c coupons) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT jsonb_build_object(
      'code', c.code,
      'type', c.type::text,
      'value', c.value,
      'maxDiscountCents', c.max_discount_cents,
      'cuisines', to_jsonb(coalesce((SELECT array_agg(x::text ORDER BY x::text) FROM unnest(c.cuisines) x), '{}'::text[])),
      'minSubtotalCents', c.min_subtotal_cents,
      'firstOrderOnly', c.first_order_only,
      'usageLimit', c.usage_limit,
      'perUserLimit', c.per_user_limit,
      'startsAt', app_iso(c.starts_at),
      'endsAt', app_iso(c.ends_at),
      'description', c.description)
  $$;

CREATE OR REPLACE FUNCTION app_jsonb_changes(o jsonb, n jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('field', k, 'old', o -> k, 'new', n -> k) ORDER BY k), '[]'::jsonb)
    FROM jsonb_object_keys(n) k
    WHERE (o -> k) IS DISTINCT FROM (n -> k)
  $$;

CREATE TABLE "coupon_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "coupon_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "changes" JSONB NOT NULL DEFAULT '[]',
  "step_up" TEXT NOT NULL DEFAULT 'none',
  "actor_kind" TEXT NOT NULL,
  "actor_id" UUID,
  "actor_name" TEXT NOT NULL,
  "actor_role" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "undo_until" TIMESTAMP(3),
  "undo_of" UUID,
  "idempotency_key" UUID,
  "at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "coupon_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "coupon_events_kind" CHECK ("kind" IN ('created', 'updated', 'switched-off', 'switched-on', 'undone',
    'used-up')),
  CONSTRAINT "coupon_events_step_up" CHECK ("step_up" IN ('entered', 'window', 'none')),
  CONSTRAINT "coupon_events_actor" CHECK ("actor_kind" IN ('staff', 'system'))
);
CREATE INDEX "coupon_events_coupon_idx" ON "coupon_events"("coupon_id", "at");
CREATE INDEX "coupon_events_created_by_idx" ON "coupon_events"("actor_id", "at") WHERE "kind" = 'created';
CREATE UNIQUE INDEX "coupon_events_undo_of_key" ON "coupon_events"("undo_of");
CREATE UNIQUE INDEX "coupon_events_idempotency_key_key" ON "coupon_events"("idempotency_key");
ALTER TABLE "coupon_events" ADD CONSTRAINT "coupon_events_coupon_id_fkey"
  FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coupon_events" ADD CONSTRAINT "coupon_events_undo_of_fkey"
  FOREIGN KEY ("undo_of") REFERENCES "coupon_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------- guards

CREATE OR REPLACE FUNCTION campaigns_guard_delete() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  IF OLD.published_at IS NOT NULL AND coalesce(current_setting('foodz.seed_clear', true), '') <> 'on' THEN
    RAISE EXCEPTION 'permission denied: a campaign that was published is kept for the record'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER campaigns_guard_delete BEFORE DELETE ON "campaigns"
  FOR EACH ROW EXECUTE FUNCTION campaigns_guard_delete();

CREATE OR REPLACE FUNCTION promotion_history_immutable() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  RAISE EXCEPTION 'permission denied: promotion history is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER campaign_versions_immutable BEFORE UPDATE ON "campaign_versions"
  FOR EACH ROW EXECUTE FUNCTION promotion_history_immutable();
CREATE TRIGGER campaign_events_immutable BEFORE UPDATE ON "campaign_events"
  FOR EACH ROW EXECUTE FUNCTION promotion_history_immutable();
CREATE TRIGGER coupon_events_immutable BEFORE UPDATE ON "coupon_events"
  FOR EACH ROW EXECUTE FUNCTION promotion_history_immutable();

-- A13.4: a public code taking its last use is noted once per crossing, whoever counted it.
CREATE OR REPLACE FUNCTION coupons_note_used_up() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF NOT NEW.is_store_credit AND NEW.owner_user_id IS NULL AND NEW.usage_limit IS NOT NULL
    AND OLD.used_count < NEW.usage_limit AND NEW.used_count >= NEW.usage_limit THEN
    INSERT INTO coupon_events (coupon_id, kind, actor_kind, actor_name, actor_role, version, at)
    VALUES (NEW.id, 'used-up', 'system', 'Foodz (automatic)', 'system', NEW.version, app_now());
    INSERT INTO audit_logs (actor_role, action, target_type, target_id, data, created_at)
    VALUES ('system', 'coupon.used-up', 'coupon', NEW.id::text,
      jsonb_build_object('version', NEW.version, 'usedCount', NEW.used_count, 'usageLimit', NEW.usage_limit), app_now());
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER coupons_note_used_up AFTER UPDATE OF used_count ON "coupons"
  FOR EACH ROW EXECUTE FUNCTION coupons_note_used_up();

-- ---------------------------------------------------------------- staff names for rows and history

-- Names for ids, as campaign and coupon screens show them: masked for the demo admin except its own.
CREATE OR REPLACE FUNCTION app_staff_names(ids uuid[]) RETURNS TABLE (id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT u.id, CASE WHEN app_masks_owner(u.id) THEN mask_name(u.name) ELSE u.name END
    FROM users u
    WHERE u.id = ANY (ids) AND app_role() IN ('admin', 'content_editor', 'support', 'system')
  $$;

-- The acting staff member as the history keeps them.
CREATE OR REPLACE FUNCTION app_promo_actor() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT CASE WHEN app_role() = 'system'
      THEN jsonb_build_object('kind', 'system', 'id', NULL, 'name', 'Foodz (automatic)', 'role', 'system')
      ELSE jsonb_build_object('kind', 'staff', 'id', app_user_id(), 'name', app_actor_name(), 'role', app_role()) END
  $$;

CREATE OR REPLACE FUNCTION app_campaign_event(target uuid, k text, sv integer, d jsonb DEFAULT '{}',
  undo timestamp(3) DEFAULT NULL, undoes uuid DEFAULT NULL, key uuid DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  a jsonb := app_promo_actor();
  made uuid;
BEGIN
  INSERT INTO campaign_events (campaign_id, kind, schedule_version, actor_kind, actor_id, actor_name, actor_role,
    data, undo_until, undo_of, idempotency_key, at)
  VALUES (target, k, sv, a ->> 'kind', (a ->> 'id')::uuid, a ->> 'name', a ->> 'role', coalesce(d, '{}'), undo,
    undoes, key, app_now())
  RETURNING id INTO made;
  RETURN made;
END
$$;

CREATE OR REPLACE FUNCTION app_campaign_version(c campaigns, k text, changed text[], restored integer,
  duplicated uuid, key uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  a jsonb := app_promo_actor();
BEGIN
  INSERT INTO campaign_versions (campaign_id, version, kind, placement, title, subtitle, coupon_id, dish_ids,
    image_upload_id, image_url, image_alt, image_decorative, cta_label, cta_href, starts_at, ends_at, priority,
    changed_fields, restored_from, duplicated_from, actor_kind, actor_id, actor_name, actor_role, idempotency_key, at)
  VALUES (c.id, c.version, k, c.placement, c.title, c.subtitle, c.coupon_id,
    coalesce((SELECT array_agg(l."B" ORDER BY l."B") FROM "_CampaignToMenuItem" l WHERE l."A" = c.id), '{}'),
    c.image_upload_id, c.image_url, c.image_alt, c.image_decorative, c.cta_label, c.cta_href, c.starts_at, c.ends_at,
    c.priority, coalesce(changed, '{}'), restored, duplicated, 'staff', (a ->> 'id')::uuid, a ->> 'name',
    a ->> 'role', key, app_now());
END
$$;

-- What a save is told when the campaign has ended: who ended it and when.
CREATE OR REPLACE FUNCTION app_campaign_ended(c campaigns) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'ended', 'early', c.ended_early_at IS NOT NULL,
      'at', app_iso(coalesce(c.ended_early_at, c.ends_at)),
      'byName', (SELECT n.name FROM app_staff_names(ARRAY[c.ended_by]) n),
      'endsAt', app_iso(c.ends_at))
  $$;

-- The newest change on a campaign, for the race words of a refused quick action.
CREATE OR REPLACE FUNCTION app_campaign_latest(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('kind', e.kind, 'actorId', e.actor_id, 'actorName', e.actor_name,
      'actorRole', e.actor_role, 'actorKind', e.actor_kind, 'at', app_iso(e.at), 'data', e.data)
    FROM campaign_events e WHERE e.campaign_id = target ORDER BY e.at DESC, e.id DESC LIMIT 1
  $$;

-- A dish slug as the menu routes accept it.
CREATE OR REPLACE FUNCTION app_dish_slug_ok(slug text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT slug IS NOT NULL AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 100 $$;

-- ---------------------------------------------------------------- app_save_campaign (§5.2)

-- `p`: { campaignId?, newId, expectedVersion?, key, mode: draft | schedule | live-now | save,
-- kind: created | saved | duplicated, placement, title, subtitle, couponId, dishIds[], imageUploadId,
-- imageUrl, imageAlt, imageDecorative, ctaLabel, ctaHref, startKind: now | at | keep | null, startsAt,
-- endsAt, order: { aboveId, belowId, seen[] } | null, restoredFrom, duplicatedFrom }.
CREATE OR REPLACE FUNCTION app_save_campaign(p jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  key uuid := (p ->> 'key')::uuid;
  target uuid := nullif(p ->> 'campaignId', '')::uuid;
  creating boolean := nullif(p ->> 'campaignId', '') IS NULL;
  mode text := p ->> 'mode';
  ver_kind text := coalesce(p ->> 'kind', CASE WHEN nullif(p ->> 'campaignId', '') IS NULL THEN 'created' ELSE 'saved' END);
  place "CampaignPlacement" := (p ->> 'placement')::"CampaignPlacement";
  new_title text := p ->> 'title';
  new_subtitle text := nullif(p ->> 'subtitle', '');
  new_coupon uuid := nullif(p ->> 'couponId', '')::uuid;
  new_dishes uuid[] := coalesce(ARRAY(SELECT DISTINCT x::uuid FROM jsonb_array_elements_text(coalesce(p -> 'dishIds', '[]')) x ORDER BY 1), '{}');
  new_upload uuid := nullif(p ->> 'imageUploadId', '')::uuid;
  new_url text := nullif(p ->> 'imageUrl', '');
  new_alt text := nullif(p ->> 'imageAlt', '');
  new_decorative boolean := coalesce((p ->> 'imageDecorative')::boolean, false);
  new_label text := nullif(p ->> 'ctaLabel', '');
  new_href text := nullif(p ->> 'ctaHref', '');
  start_kind text := nullif(p ->> 'startKind', '');
  starts timestamp(3);
  ends timestamp(3) := app_utc(p ->> 'endsAt');
  prev campaigns%ROWTYPE;
  c campaigns%ROWTYPE;
  st text := NULL;
  old_dishes uuid[] := '{}';
  problems jsonb := '[]';
  cp coupons%ROWTYPE;
  up uploads%ROWTYPE;
  href_slug text;
  publishing boolean;
  published_now boolean := false;
  start_locked boolean := false;
  changed text[] := '{}';
  sched_moved boolean := false;
  events text[] := '{}';
  ord jsonb := CASE WHEN jsonb_typeof(p -> 'order') = 'object' THEN p -> 'order' END;
  overlap uuid[] := '{}';
  seen uuid[];
  above_p integer;
  below_p integer;
  new_priority integer;
  pos integer := NULL;
  total integer := NULL;
  this_id uuid;
  replay uuid;
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;

  -- One press at a time per key: a double press waits, then answers the first result.
  PERFORM pg_advisory_xact_lock(hashtextextended('campaign-save:' || key::text, 0));
  SELECT campaign_id INTO replay FROM campaign_versions WHERE idempotency_key = key;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'campaignId', replay);
  END IF;

  IF creating THEN
    this_id := (p ->> 'newId')::uuid;
    IF mode NOT IN ('draft', 'schedule', 'live-now') THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problems', jsonb_build_array(
        jsonb_build_object('field', 'schedule', 'code', 'SCHEDULE_INVALID', 'why', 'mode')));
    END IF;
  ELSE
    this_id := target;
    SELECT * INTO prev FROM campaigns WHERE id = target FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'not-found');
    END IF;
    st := app_campaign_status(prev, now_);
    IF st = 'ended' THEN
      RETURN app_campaign_ended(prev);
    END IF;
    IF (p ->> 'expectedVersion')::integer IS DISTINCT FROM prev.version THEN
      RETURN jsonb_build_object('outcome', 'stale', 'version', prev.version);
    END IF;
    IF st = 'live' AND mode = 'live-now' THEN
      RETURN jsonb_build_object('outcome', 'already-live', 'at', app_iso(coalesce(prev.first_live_at, prev.starts_at)));
    END IF;
    IF (st = 'draft' AND mode NOT IN ('draft', 'schedule', 'live-now'))
      OR (st = 'scheduled' AND mode NOT IN ('save', 'live-now'))
      OR (st IN ('live', 'paused') AND mode <> 'save') THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problems', jsonb_build_array(
        jsonb_build_object('field', 'schedule', 'code', 'SCHEDULE_INVALID', 'why', 'mode')));
    END IF;
    IF prev.published_at IS NOT NULL AND place <> prev.placement THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problems', jsonb_build_array(
        jsonb_build_object('field', 'placement', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED', 'why', 'placement-locked')));
    END IF;
    old_dishes := coalesce((SELECT array_agg(l."B" ORDER BY l."B") FROM "_CampaignToMenuItem" l WHERE l."A" = target), '{}');
    start_locked := prev.published_at IS NOT NULL AND (prev.first_live_at IS NOT NULL OR prev.starts_at <= now_);
  END IF;

  publishing := mode IN ('schedule', 'live-now') OR (NOT creating AND prev.published_at IS NOT NULL);

  -- Placement fields (§4.4): a field the placement doesn't use is refused, never dropped.
  IF place = 'ANNOUNCEMENT_BAR' THEN
    IF cardinality(new_dishes) > 0 THEN
      problems := problems || jsonb_build_object('field', 'dishes', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED');
    END IF;
    IF new_upload IS NOT NULL OR new_url IS NOT NULL THEN
      problems := problems || jsonb_build_object('field', 'picture', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED');
    END IF;
    IF new_href IS NOT NULL OR new_label IS NOT NULL THEN
      problems := problems || jsonb_build_object('field', 'button', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED');
    END IF;
    IF new_subtitle IS NOT NULL AND char_length(new_subtitle) > 100 THEN
      problems := problems || jsonb_build_object('field', 'subtitle', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED');
    END IF;
  ELSIF place = 'MENU_TOP' THEN
    IF new_coupon IS NOT NULL THEN
      problems := problems || jsonb_build_object('field', 'code', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED');
    END IF;
    IF new_upload IS NOT NULL OR new_url IS NOT NULL THEN
      problems := problems || jsonb_build_object('field', 'picture', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED');
    END IF;
    IF new_href IS NOT NULL OR new_label IS NOT NULL THEN
      problems := problems || jsonb_build_object('field', 'button', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED');
    END IF;
    IF cardinality(new_dishes) NOT BETWEEN 1 AND 6 THEN
      problems := problems || jsonb_build_object('field', 'dishes', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED');
    END IF;
  ELSE
    IF cardinality(new_dishes) > 4 THEN
      problems := problems || jsonb_build_object('field', 'dishes', 'code', 'PLACEMENT_FIELD_NOT_ALLOWED');
    END IF;
  END IF;

  -- The code: public, and for a content editor a newly attached one must be on or scheduled.
  IF new_coupon IS NOT NULL THEN
    SELECT * INTO cp FROM coupons WHERE id = new_coupon;
    IF NOT FOUND OR cp.owner_user_id IS NOT NULL OR cp.is_store_credit
      OR (app_role() = 'content_editor' AND new_coupon IS DISTINCT FROM prev.coupon_id
        AND app_coupon_status(cp, now_) NOT IN ('on', 'scheduled')) THEN
      problems := problems || jsonb_build_object('field', 'code', 'code', 'COUPON_NOT_PUBLIC');
    END IF;
  END IF;

  -- Dishes exist and have a slug the menu routes accept.
  IF EXISTS (SELECT 1 FROM unnest(new_dishes) d WHERE NOT EXISTS (SELECT 1 FROM menu_items m WHERE m.id = d)) THEN
    problems := problems || jsonb_build_object('field', 'dishes', 'code', 'DISH_NOT_FOUND');
  ELSIF EXISTS (SELECT 1 FROM menu_items m WHERE m.id = ANY (new_dishes) AND NOT app_dish_slug_ok(m.slug)) THEN
    problems := problems || jsonb_build_object('field', 'dishes', 'code', 'DISH_SLUG_INVALID');
  END IF;

  -- The button: a path on this site; a dish address names a dish on the menu.
  IF (new_href IS NULL) <> (new_label IS NULL) THEN
    problems := problems || jsonb_build_object('field', 'button', 'code', 'CAMPAIGN_LINK_NOT_SITE_PATH');
  ELSIF new_href IS NOT NULL THEN
    IF NOT (new_href ~ '^/(?![/\\])[^[:space:][:cntrl:]]*$') OR length(new_href) > 200 THEN
      problems := problems || jsonb_build_object('field', 'button', 'code', 'CAMPAIGN_LINK_NOT_SITE_PATH');
    ELSIF new_href ~ '^/menu/' THEN
      href_slug := substring(new_href FROM '^/menu/([^?#]*)');
      IF NOT app_dish_slug_ok(href_slug) THEN
        problems := problems || jsonb_build_object('field', 'button', 'code', 'DISH_SLUG_INVALID');
      ELSIF NOT EXISTS (SELECT 1 FROM menu_items m WHERE m.slug = href_slug) THEN
        problems := problems || jsonb_build_object('field', 'button', 'code', 'DISH_NOT_FOUND');
      END IF;
    ELSIF new_href ~ '^/menu\?' AND NOT (new_href ~ '^/menu\?cuisine=(korean|thai|vietnamese)(#.*)?$') THEN
      problems := problems || jsonb_build_object('field', 'button', 'code', 'CAMPAIGN_LINK_NOT_SITE_PATH');
    END IF;
  END IF;

  -- The picture: one of an upload or an address, with a description or marked decorative.
  IF new_upload IS NOT NULL AND new_url IS NOT NULL THEN
    problems := problems || jsonb_build_object('field', 'picture', 'code', 'IMAGE_LINK_INVALID');
  ELSIF new_upload IS NOT NULL THEN
    SELECT * INTO up FROM uploads WHERE id = new_upload;
    IF NOT FOUND OR up.purpose <> 'BANNER' OR up.bucket <> 'PUBLIC' OR up.status <> 'READY'
      OR NOT (new_upload IS NOT DISTINCT FROM prev.image_upload_id
        OR (up.owner_id = app_user_id() AND up.created_at > now_ - interval '24 hours')) THEN
      problems := problems || jsonb_build_object('field', 'picture', 'code', 'IMAGE_LINK_INVALID');
    END IF;
  ELSIF new_url IS NOT NULL THEN
    IF NOT (new_url ~ '^(/(?![/\\])|https://)[^[:space:][:cntrl:]]+$') OR length(new_url) > 2048 THEN
      problems := problems || jsonb_build_object('field', 'picture', 'code', 'IMAGE_LINK_INVALID');
    END IF;
  END IF;
  IF (new_upload IS NOT NULL OR new_url IS NOT NULL) AND ((new_alt IS NULL) = (NOT new_decorative)) THEN
    problems := problems || jsonb_build_object('field', 'picture', 'code', 'IMAGE_LINK_INVALID');
  END IF;

  -- The schedule, in instants (§3.3).
  starts := CASE start_kind
    WHEN 'now' THEN now_
    WHEN 'at' THEN app_utc(p ->> 'startsAt')
    WHEN 'keep' THEN prev.starts_at
    ELSE NULL END;
  IF mode = 'live-now' THEN
    starts := now_;
  END IF;
  IF start_locked AND starts IS DISTINCT FROM prev.starts_at THEN
    RETURN jsonb_build_object('outcome', 'already-live', 'at', app_iso(coalesce(prev.first_live_at, prev.starts_at)));
  END IF;
  IF publishing THEN
    IF starts IS NULL THEN
      problems := problems || jsonb_build_object('field', 'schedule.start', 'code', 'SCHEDULE_INVALID', 'why', 'missing-start');
    END IF;
    IF ends IS NULL THEN
      problems := problems || jsonb_build_object('field', 'schedule.end', 'code', 'SCHEDULE_INVALID', 'why', 'missing-end');
    END IF;
    IF mode <> 'live-now' AND starts IS NOT NULL AND starts <= now_ AND NOT start_locked
      AND (creating OR starts IS DISTINCT FROM prev.starts_at) THEN
      problems := problems || jsonb_build_object('field', 'schedule.start', 'code', 'SCHEDULE_INVALID', 'why', 'start-past');
    END IF;
    IF ends IS NOT NULL AND ends <= now_ THEN
      problems := problems || jsonb_build_object('field', 'schedule.end', 'code', 'SCHEDULE_INVALID', 'why', 'end-past');
    END IF;
  END IF;
  IF starts IS NOT NULL AND ends IS NOT NULL THEN
    IF ends < starts + interval '15 minutes' THEN
      problems := problems || jsonb_build_object('field', 'schedule.end', 'code', 'SCHEDULE_INVALID', 'why', 'end-too-soon');
    ELSIF ends > starts + interval '1 year 1 day' THEN
      problems := problems || jsonb_build_object('field', 'schedule.end', 'code', 'SCHEDULE_INVALID', 'why', 'end-too-far');
    END IF;
  END IF;

  IF jsonb_array_length(problems) > 0 THEN
    RETURN jsonb_build_object('outcome', 'invalid', 'problems', problems);
  END IF;

  -- The order (§4.3), under the placement's lock.
  new_priority := CASE WHEN creating THEN NULL ELSE prev.priority END;
  IF ord IS NOT NULL AND starts IS NOT NULL AND ends IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('campaigns:' || place::text, 0));
    overlap := coalesce(ARRAY(
      SELECT o.id FROM campaigns o
      WHERE o.placement = place AND o.id <> this_id AND o.published_at IS NOT NULL AND o.ended_early_at IS NULL
        AND o.ends_at > now_ AND o.starts_at < ends AND o.ends_at > starts
      ORDER BY o.id), '{}');
    seen := coalesce(ARRAY(SELECT DISTINCT x::uuid FROM jsonb_array_elements_text(coalesce(ord -> 'seen', '[]')) x
      ORDER BY 1), '{}');
    IF overlap IS DISTINCT FROM seen THEN
      RETURN jsonb_build_object('outcome', 'overlap-changed');
    END IF;
    IF nullif(ord ->> 'aboveId', '') IS NOT NULL OR nullif(ord ->> 'belowId', '') IS NOT NULL THEN
      IF (nullif(ord ->> 'aboveId', '') IS NOT NULL AND NOT (ord ->> 'aboveId')::uuid = ANY (overlap))
        OR (nullif(ord ->> 'belowId', '') IS NOT NULL AND NOT (ord ->> 'belowId')::uuid = ANY (overlap)) THEN
        RETURN jsonb_build_object('outcome', 'overlap-changed');
      END IF;
      new_priority := NULL;
      FOR attempt IN 1..2 LOOP
        above_p := (SELECT priority FROM campaigns WHERE id = nullif(ord ->> 'aboveId', '')::uuid);
        below_p := (SELECT priority FROM campaigns WHERE id = nullif(ord ->> 'belowId', '')::uuid);
        IF above_p IS NOT NULL AND below_p IS NOT NULL THEN
          IF above_p - below_p >= 2 THEN
            new_priority := floor((above_p::numeric + below_p::numeric) / 2)::integer;
            EXIT;
          END IF;
          -- No whole number left between them: space the placement out and try once more.
          PERFORM app_respace_priorities(place);
        ELSIF above_p IS NOT NULL THEN
          new_priority := above_p - 1024;
          EXIT;
        ELSE
          new_priority := below_p + 1024;
          EXIT;
        END IF;
      END LOOP;
      IF new_priority IS NULL THEN
        RETURN jsonb_build_object('outcome', 'overlap-changed');
      END IF;
      IF NOT creating THEN
        -- A re-spacing may have moved this row too; compare with what it holds now.
        prev.priority := (SELECT priority FROM campaigns WHERE id = this_id);
      END IF;
    END IF;
  END IF;
  IF new_priority IS NULL THEN
    new_priority := coalesce((SELECT min(priority) FROM campaigns WHERE placement = place), 1024) - 1024;
  END IF;

  -- What changed, for the version and the audit.
  IF NOT creating THEN
    IF new_title IS DISTINCT FROM prev.title THEN changed := changed || 'title'::text; END IF;
    IF new_subtitle IS DISTINCT FROM prev.subtitle THEN changed := changed || 'subtitle'::text; END IF;
    IF new_coupon IS DISTINCT FROM prev.coupon_id THEN changed := changed || 'code'::text; END IF;
    IF new_dishes IS DISTINCT FROM old_dishes THEN changed := changed || 'dishes'::text; END IF;
    IF (new_upload, new_url, new_alt, new_decorative)
      IS DISTINCT FROM (prev.image_upload_id, prev.image_url, prev.image_alt, prev.image_decorative) THEN
      changed := changed || 'picture'::text;
    END IF;
    IF (new_label, new_href) IS DISTINCT FROM (prev.cta_label, prev.cta_href) THEN changed := changed || 'button'::text; END IF;
    IF (starts, ends) IS DISTINCT FROM (prev.starts_at, prev.ends_at) THEN changed := changed || 'schedule'::text; END IF;
    IF new_priority IS DISTINCT FROM prev.priority THEN changed := changed || 'order'::text; END IF;
    published_now := prev.published_at IS NULL AND mode IN ('schedule', 'live-now');
    IF cardinality(changed) = 0 AND NOT published_now AND mode <> 'live-now' THEN
      RETURN jsonb_build_object('outcome', 'done', 'campaignId', this_id, 'unchanged', true,
        'version', prev.version, 'scheduleVersion', prev.schedule_version, 'scheduleMoved', false,
        'changedFields', '[]'::jsonb, 'events', '[]'::jsonb, 'status', st, 'publishedNow', false,
        'startsAt', app_iso(prev.starts_at), 'endsAt', app_iso(prev.ends_at), 'priority', prev.priority);
    END IF;
    sched_moved := published_now OR mode = 'live-now'
      OR (prev.published_at IS NOT NULL AND (starts, ends) IS DISTINCT FROM (prev.starts_at, prev.ends_at));
    UPDATE campaigns SET
      placement = place, title = new_title, subtitle = new_subtitle, coupon_id = new_coupon,
      image_upload_id = new_upload, image_url = new_url, image_alt = new_alt, image_decorative = new_decorative,
      cta_label = new_label, cta_href = new_href, starts_at = starts, ends_at = ends, priority = new_priority,
      published_at = CASE WHEN mode IN ('schedule', 'live-now') THEN coalesce(published_at, now_) ELSE published_at END,
      first_live_at = CASE WHEN mode = 'live-now' THEN coalesce(first_live_at, now_) ELSE first_live_at END,
      version = version + 1,
      schedule_version = schedule_version + CASE WHEN sched_moved THEN 1 ELSE 0 END,
      updated_by = app_user_id(), updated_at = now_
    WHERE id = this_id
    RETURNING * INTO c;
  ELSE
    published_now := mode IN ('schedule', 'live-now');
    sched_moved := published_now;
    INSERT INTO campaigns (id, title, subtitle, cta_label, cta_href, placement, coupon_id, priority, starts_at, ends_at,
      created_at, updated_at, published_at, first_live_at, image_upload_id, image_url, image_alt, image_decorative,
      version, schedule_version, created_by, updated_by)
    VALUES (this_id, new_title, new_subtitle, new_label, new_href, place, new_coupon, new_priority, starts, ends,
      now_, now_, CASE WHEN published_now THEN now_ END, CASE WHEN mode = 'live-now' THEN now_ END,
      new_upload, new_url, new_alt, new_decorative, 1, CASE WHEN published_now THEN 1 ELSE 0 END,
      app_user_id(), app_user_id())
    RETURNING * INTO c;
  END IF;

  IF creating OR 'dishes' = ANY (changed) THEN
    DELETE FROM "_CampaignToMenuItem" WHERE "A" = this_id;
    INSERT INTO "_CampaignToMenuItem" ("A", "B") SELECT this_id, d FROM unnest(new_dishes) d;
  END IF;

  PERFORM app_campaign_version(c, ver_kind, changed, (p ->> 'restoredFrom')::integer,
    nullif(p ->> 'duplicatedFrom', '')::uuid, key);

  IF mode = 'live-now' THEN
    PERFORM app_campaign_event(this_id, 'went-live-now', c.schedule_version,
      jsonb_build_object('startsAt', app_iso(c.starts_at), 'endsAt', app_iso(c.ends_at)));
    events := events || 'went-live-now'::text;
  ELSIF published_now THEN
    PERFORM app_campaign_event(this_id, 'scheduled', c.schedule_version,
      jsonb_build_object('startsAt', app_iso(c.starts_at), 'endsAt', app_iso(c.ends_at)));
    events := events || 'scheduled'::text;
  ELSIF NOT creating AND prev.published_at IS NOT NULL AND sched_moved THEN
    PERFORM app_campaign_event(this_id, 'rescheduled', c.schedule_version, jsonb_build_object(
      'from', jsonb_build_object('startsAt', app_iso(prev.starts_at), 'endsAt', app_iso(prev.ends_at)),
      'to', jsonb_build_object('startsAt', app_iso(c.starts_at), 'endsAt', app_iso(c.ends_at))));
    events := events || 'rescheduled'::text;
  END IF;

  IF NOT creating AND 'order' = ANY (changed) AND c.published_at IS NOT NULL THEN
    SELECT count(*) + 1 INTO pos FROM campaigns o
    WHERE o.id = ANY (overlap)
      AND (o.priority > c.priority OR (o.priority = c.priority AND (o.ends_at, o.id) < (c.ends_at, c.id)));
    total := cardinality(overlap) + 1;
    PERFORM app_campaign_event(this_id, 'order-changed', c.schedule_version,
      jsonb_build_object('position', pos, 'of', total, 'placement', place::text));
    events := events || 'order-changed'::text;
  END IF;

  RETURN jsonb_build_object('outcome', 'done', 'campaignId', this_id, 'unchanged', false, 'version', c.version,
    'scheduleVersion', c.schedule_version, 'scheduleMoved', sched_moved, 'changedFields', to_jsonb(changed),
    'events', to_jsonb(events), 'status', app_campaign_status(c, now_), 'publishedNow', published_now,
    'startsAt', app_iso(c.starts_at), 'endsAt', app_iso(c.ends_at), 'position', pos, 'of', total,
    'priority', c.priority);
END
$$;

-- ---------------------------------------------------------------- pause, resume, end now (§5.4)

CREATE OR REPLACE FUNCTION app_campaign_quick(target uuid, action text, key uuid, undo_seconds integer DEFAULT 10)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  c campaigns%ROWTYPE;
  st text;
  e campaign_events%ROWTYPE;
  made uuid;
  undo timestamp(3) := app_now() + make_interval(secs => least(greatest(coalesce(undo_seconds, 10), 1), 10));
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  IF action NOT IN ('pause', 'resume', 'end-now') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('campaign-quick:' || key::text, 0));
  SELECT * INTO e FROM campaign_events WHERE idempotency_key = key;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'campaignId', e.campaign_id, 'eventId', e.id, 'kind', e.kind,
      'undoUntil', app_iso(e.undo_until), 'scheduleVersion', e.schedule_version);
  END IF;

  SELECT * INTO c FROM campaigns WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  st := app_campaign_status(c, now_);

  IF action = 'pause' THEN
    IF st NOT IN ('live', 'scheduled') THEN
      RETURN jsonb_build_object('outcome', 'state', 'status', st, 'latest', app_campaign_latest(target));
    END IF;
    UPDATE campaigns SET paused_at = now_, paused_by = app_user_id(), schedule_version = schedule_version + 1,
      updated_at = now_
    WHERE id = target RETURNING * INTO c;
    made := app_campaign_event(target, 'paused', c.schedule_version, '{}', undo, NULL, key);
  ELSIF action = 'resume' THEN
    IF st = 'ended' AND c.paused_at IS NOT NULL AND c.ended_early_at IS NULL THEN
      RETURN jsonb_build_object('outcome', 'ended', 'early', false, 'whilePaused', true, 'endsAt', app_iso(c.ends_at));
    END IF;
    IF st <> 'paused' THEN
      RETURN jsonb_build_object('outcome', 'state', 'status', st, 'latest', app_campaign_latest(target));
    END IF;
    UPDATE campaigns SET paused_at = NULL, paused_by = NULL, schedule_version = schedule_version + 1,
      first_live_at = CASE WHEN first_live_at IS NULL AND starts_at <= now_ AND ends_at > now_ THEN now_
        ELSE first_live_at END,
      updated_at = now_
    WHERE id = target RETURNING * INTO c;
    undo := NULL;
    made := app_campaign_event(target, 'resumed', c.schedule_version, '{}', NULL, NULL, key);
  ELSE
    IF st <> 'live' THEN
      RETURN jsonb_build_object('outcome', 'state', 'status', st, 'latest', app_campaign_latest(target));
    END IF;
    UPDATE campaigns SET ended_early_at = now_, ended_by = app_user_id(), schedule_version = schedule_version + 1,
      updated_at = now_
    WHERE id = target RETURNING * INTO c;
    made := app_campaign_event(target, 'ended-early', c.schedule_version,
      jsonb_build_object('plannedEnd', app_iso(c.ends_at)), undo, NULL, key);
  END IF;

  RETURN jsonb_build_object('outcome', 'done', 'campaignId', target, 'eventId', made, 'undoUntil', app_iso(undo),
    'scheduleVersion', c.schedule_version, 'was', st, 'status', app_campaign_status(c, now_), 'plannedEnd', app_iso(c.ends_at),
    'startsAt', app_iso(c.starts_at), 'endsAt', app_iso(c.ends_at), 'couponId', c.coupon_id);
END
$$;

-- ---------------------------------------------------------------- undo (§5.5)

CREATE OR REPLACE FUNCTION app_undo_campaign(target uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  e campaign_events%ROWTYPE;
  c campaigns%ROWTYPE;
  step text;
  made uuid;
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  SELECT * INTO e FROM campaign_events WHERE id = target;
  IF NOT FOUND OR e.kind NOT IN ('paused', 'ended-early') THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF e.actor_id IS DISTINCT FROM app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'not-yours');
  END IF;
  SELECT * INTO c FROM campaigns WHERE id = e.campaign_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM campaign_events WHERE undo_of = target) THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'campaignId', c.id, 'scheduleVersion', c.schedule_version,
      'step', CASE WHEN e.kind = 'paused' THEN 'pause' ELSE 'end' END);
  END IF;
  IF e.undo_until IS NULL OR now_ > e.undo_until THEN
    RETURN jsonb_build_object('outcome', 'window-over');
  END IF;
  IF c.schedule_version <> e.schedule_version THEN
    RETURN jsonb_build_object('outcome', 'state', 'latest', app_campaign_latest(c.id));
  END IF;
  IF e.kind = 'paused' THEN
    step := 'pause';
    UPDATE campaigns SET paused_at = NULL, paused_by = NULL, schedule_version = schedule_version + 1,
      updated_at = now_
    WHERE id = c.id RETURNING * INTO c;
  ELSE
    step := 'end';
    IF c.ends_at <= now_ THEN
      RETURN jsonb_build_object('outcome', 'ended', 'early', false, 'endsAt', app_iso(c.ends_at));
    END IF;
    UPDATE campaigns SET ended_early_at = NULL, ended_by = NULL, schedule_version = schedule_version + 1,
      updated_at = now_
    WHERE id = c.id RETURNING * INTO c;
  END IF;
  made := app_campaign_event(c.id, 'undone', c.schedule_version, jsonb_build_object('step', step), NULL, target);
  RETURN jsonb_build_object('outcome', 'done', 'campaignId', c.id, 'eventId', made, 'step', step,
    'scheduleVersion', c.schedule_version, 'status', app_campaign_status(c, now_),
    'startsAt', app_iso(c.starts_at), 'endsAt', app_iso(c.ends_at));
END
$$;

-- ---------------------------------------------------------------- delete a draft (§5.4)

CREATE OR REPLACE FUNCTION app_delete_campaign_draft(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  c campaigns%ROWTYPE;
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  SELECT * INTO c FROM campaigns WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF c.first_live_at IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'was-live');
  END IF;
  IF c.published_at IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'not-draft');
  END IF;
  IF c.version <> expected THEN
    RETURN jsonb_build_object('outcome', 'stale', 'version', c.version);
  END IF;
  DELETE FROM campaigns WHERE id = target;
  RETURN jsonb_build_object('outcome', 'done', 'campaignId', target, 'title', c.title);
END
$$;

-- ---------------------------------------------------------------- start and end on time (§7)

CREATE OR REPLACE FUNCTION app_campaign_start(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  c campaigns%ROWTYPE;
BEGIN
  IF app_role() <> 'system' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT * INTO c FROM campaigns WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'nothing');
  END IF;
  IF c.schedule_version <> expected THEN
    RETURN jsonb_build_object('outcome', 'stale', 'scheduleVersion', c.schedule_version);
  END IF;
  IF c.published_at IS NULL OR c.paused_at IS NOT NULL OR c.ended_early_at IS NOT NULL OR c.first_live_at IS NOT NULL
    OR c.ends_at <= now_ THEN
    RETURN jsonb_build_object('outcome', 'nothing');
  END IF;
  IF c.starts_at > now_ THEN
    RETURN jsonb_build_object('outcome', 'not-due', 'startsAt', app_iso(c.starts_at));
  END IF;
  UPDATE campaigns SET first_live_at = c.starts_at WHERE id = target;
  PERFORM app_campaign_event(target, 'started', c.schedule_version,
    jsonb_build_object('startsAt', app_iso(c.starts_at)));
  RETURN jsonb_build_object('outcome', 'done', 'campaignId', target, 'startsAt', app_iso(c.starts_at),
    'endsAt', app_iso(c.ends_at), 'scheduleVersion', c.schedule_version, 'version', c.version);
END
$$;

CREATE OR REPLACE FUNCTION app_campaign_end(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  c campaigns%ROWTYPE;
BEGIN
  IF app_role() <> 'system' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT * INTO c FROM campaigns WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'nothing');
  END IF;
  IF c.schedule_version <> expected THEN
    RETURN jsonb_build_object('outcome', 'stale', 'scheduleVersion', c.schedule_version);
  END IF;
  IF c.published_at IS NULL OR c.ended_early_at IS NOT NULL OR c.end_recorded_at IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'nothing');
  END IF;
  IF c.ends_at > now_ THEN
    RETURN jsonb_build_object('outcome', 'not-due', 'endsAt', app_iso(c.ends_at));
  END IF;
  UPDATE campaigns SET end_recorded_at = now_ WHERE id = target;
  PERFORM app_campaign_event(target, 'ended', c.schedule_version, jsonb_build_object('endsAt', app_iso(c.ends_at)));
  RETURN jsonb_build_object('outcome', 'done', 'campaignId', target, 'endsAt', app_iso(c.ends_at),
    'scheduleVersion', c.schedule_version, 'version', c.version, 'paused', c.paused_at IS NOT NULL);
END
$$;

-- ---------------------------------------------------------------- coupons: history rows

CREATE OR REPLACE FUNCTION app_coupon_event(target uuid, k text, ver integer, ch jsonb, step text,
  undo timestamp(3) DEFAULT NULL, undoes uuid DEFAULT NULL, key uuid DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  a jsonb := app_promo_actor();
  made uuid;
BEGIN
  INSERT INTO coupon_events (coupon_id, kind, changes, step_up, actor_kind, actor_id, actor_name, actor_role, version,
    undo_until, undo_of, idempotency_key, at)
  VALUES (target, k, coalesce(ch, '[]'), coalesce(step, 'none'), a ->> 'kind', (a ->> 'id')::uuid, a ->> 'name',
    a ->> 'role', ver, undo, undoes, key, app_now())
  RETURNING id INTO made;
  RETURN made;
END
$$;

-- The newest change on a coupon, for a stale form's words.
CREATE OR REPLACE FUNCTION app_coupon_latest(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('kind', e.kind, 'actorId', e.actor_id, 'actorName', e.actor_name,
      'actorRole', e.actor_role, 'actorKind', e.actor_kind, 'at', app_iso(e.at), 'changes', e.changes,
      'version', e.version)
    FROM coupon_events e WHERE e.coupon_id = target ORDER BY e.at DESC, e.id DESC LIMIT 1
  $$;

-- What a taken code is told about the coupon that holds it.
CREATE OR REPLACE FUNCTION app_coupon_taken(code_ text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'taken', 'code', c.code, 'status', app_coupon_status(c, app_now()),
      'endsAt', app_iso(c.ends_at), 'createdAt', app_iso(c.created_at),
      'createdBy', (SELECT n.name FROM app_staff_names(ARRAY[c.created_by]) n),
      'private', c.is_store_credit OR c.owner_user_id IS NOT NULL)
    FROM coupons c WHERE c.code = code_
  $$;

-- ---------------------------------------------------------------- app_save_coupon (§11.2)

-- `p`: { couponId?, newId, expectedVersion?, key, code, description, type, value, maxDiscountCents,
-- cuisines[], minSubtotalCents, firstOrderOnly, usageLimit, perUserLimit, startKind: now | at | keep,
-- startsAt, endsAt, on, stepUp: entered | window | none }.
CREATE OR REPLACE FUNCTION app_save_coupon(p jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  key uuid := (p ->> 'key')::uuid;
  target uuid := nullif(p ->> 'couponId', '')::uuid;
  creating boolean := nullif(p ->> 'couponId', '') IS NULL;
  new_code text := p ->> 'code';
  new_type "CouponType" := (p ->> 'type')::"CouponType";
  start_kind text := p ->> 'startKind';
  starts timestamp(3);
  ends timestamp(3) := app_utc(p ->> 'endsAt');
  prev coupons%ROWTYPE;
  c coupons%ROWTYPE;
  e coupon_events%ROWTYPE;
  problems jsonb := '[]';
  made_count integer;
  oldest timestamp(3);
  ch jsonb;
  ev uuid;
  uses integer;
  this_id uuid;
BEGIN
  IF app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('coupon-save:' || key::text, 0));
  SELECT * INTO e FROM coupon_events WHERE idempotency_key = key;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'couponId', e.coupon_id, 'version', e.version);
  END IF;

  IF NOT creating THEN
    SELECT * INTO prev FROM coupons WHERE id = target FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'not-found');
    END IF;
    IF prev.is_store_credit OR prev.owner_user_id IS NOT NULL THEN
      RETURN jsonb_build_object('outcome', 'store-credit');
    END IF;
    IF (p ->> 'expectedVersion')::integer IS DISTINCT FROM prev.version THEN
      RETURN jsonb_build_object('outcome', 'stale', 'version', prev.version, 'latest', app_coupon_latest(target));
    END IF;
    uses := prev.used_count;
    IF (new_code IS DISTINCT FROM prev.code OR new_type IS DISTINCT FROM prev.type)
      AND (prev.used_count > 0 OR EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = target)) THEN
      RETURN jsonb_build_object('outcome', 'locked', 'uses',
        greatest(prev.used_count, (SELECT count(*) FROM coupon_redemptions r WHERE r.coupon_id = target)));
    END IF;
    IF (p ->> 'usageLimit') IS NOT NULL AND (p ->> 'usageLimit')::integer < prev.used_count THEN
      RETURN jsonb_build_object('outcome', 'below-uses', 'uses', prev.used_count);
    END IF;
  END IF;

  IF new_code LIKE 'CREDIT-%' AND (creating OR new_code IS DISTINCT FROM prev.code) THEN
    problems := problems || jsonb_build_object('field', 'code', 'code', 'CODE_RESERVED');
  END IF;

  starts := CASE start_kind
    WHEN 'now' THEN now_
    WHEN 'at' THEN app_utc(p ->> 'startsAt')
    WHEN 'keep' THEN prev.starts_at
    ELSE NULL END;
  IF starts IS NULL THEN
    problems := problems || jsonb_build_object('field', 'starts', 'code', 'SCHEDULE_INVALID', 'why', 'missing-start');
  ELSIF start_kind = 'at' AND starts <= now_ AND (creating OR starts IS DISTINCT FROM prev.starts_at) THEN
    problems := problems || jsonb_build_object('field', 'starts', 'code', 'SCHEDULE_INVALID', 'why', 'start-past');
  END IF;
  IF ends IS NOT NULL AND (creating OR ends IS DISTINCT FROM prev.ends_at) THEN
    IF ends <= now_ THEN
      problems := problems || jsonb_build_object('field', 'ends', 'code', 'SCHEDULE_INVALID', 'why', 'end-past');
    ELSIF starts IS NOT NULL AND ends <= starts THEN
      problems := problems || jsonb_build_object('field', 'ends', 'code', 'SCHEDULE_INVALID', 'why', 'end-before-start');
    END IF;
  END IF;
  IF jsonb_array_length(problems) > 0 THEN
    RETURN jsonb_build_object('outcome', 'invalid', 'problems', problems);
  END IF;

  IF creating THEN
    -- The create stop (Z16): 20 an hour per admin, counted here so it holds with Redis down.
    PERFORM pg_advisory_xact_lock(hashtextextended('coupons:create:' || app_user_id()::text, 0));
    SELECT count(*), min(at) INTO made_count, oldest FROM coupon_events
    WHERE kind = 'created' AND actor_id = app_user_id() AND at > now_ - interval '1 hour';
    IF made_count >= 20 THEN
      RETURN jsonb_build_object('outcome', 'rate-limited', 'retryAt', app_iso(oldest + interval '1 hour'));
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM coupons WHERE code = new_code AND id IS DISTINCT FROM target) THEN
    RETURN app_coupon_taken(new_code);
  END IF;

  BEGIN
    IF creating THEN
      this_id := (p ->> 'newId')::uuid;
      INSERT INTO coupons (id, code, description, type, value, min_subtotal_cents, max_discount_cents, usage_limit,
        per_user_limit, cuisines, is_active, starts_at, ends_at, created_at, updated_at, first_order_only, version,
        created_by, updated_by)
      VALUES (this_id, new_code, nullif(p ->> 'description', ''), new_type, (p ->> 'value')::integer,
        (p ->> 'minSubtotalCents')::integer, (p ->> 'maxDiscountCents')::integer, (p ->> 'usageLimit')::integer,
        (p ->> 'perUserLimit')::integer,
        coalesce(ARRAY(SELECT x::"Cuisine" FROM jsonb_array_elements_text(coalesce(p -> 'cuisines', '[]')) x), '{}'),
        coalesce((p ->> 'on')::boolean, true), starts, ends, now_, now_,
        coalesce((p ->> 'firstOrderOnly')::boolean, false), 1, app_user_id(), app_user_id())
      RETURNING * INTO c;
      IF NOT c.is_active THEN
        UPDATE coupons SET disabled_at = now_, disabled_by = app_user_id() WHERE id = this_id RETURNING * INTO c;
      END IF;
      ch := app_jsonb_changes('{}'::jsonb, app_coupon_terms(c));
      ev := app_coupon_event(this_id, 'created', 1, ch, p ->> 'stepUp', NULL, NULL, key);
    ELSE
      this_id := target;
      UPDATE coupons SET code = new_code, description = nullif(p ->> 'description', ''), type = new_type,
        value = (p ->> 'value')::integer, min_subtotal_cents = (p ->> 'minSubtotalCents')::integer,
        max_discount_cents = (p ->> 'maxDiscountCents')::integer, usage_limit = (p ->> 'usageLimit')::integer,
        per_user_limit = (p ->> 'perUserLimit')::integer,
        cuisines = coalesce(ARRAY(SELECT x::"Cuisine" FROM jsonb_array_elements_text(coalesce(p -> 'cuisines', '[]')) x), '{}'),
        starts_at = starts, ends_at = ends, first_order_only = coalesce((p ->> 'firstOrderOnly')::boolean, false)
      WHERE id = target
      RETURNING * INTO c;
      ch := app_jsonb_changes(app_coupon_terms(prev), app_coupon_terms(c));
      IF jsonb_array_length(ch) = 0 THEN
        RETURN jsonb_build_object('outcome', 'done', 'couponId', target, 'version', prev.version, 'unchanged', true,
          'changes', '[]'::jsonb, 'created', false);
      END IF;
      UPDATE coupons SET version = version + 1, updated_by = app_user_id(), updated_at = now_
      WHERE id = target RETURNING * INTO c;
      ev := app_coupon_event(target, 'updated', c.version, ch, p ->> 'stepUp', NULL, NULL, key);
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RETURN app_coupon_taken(new_code) || jsonb_build_object('race', true);
  END;

  RETURN jsonb_build_object('outcome', 'done', 'couponId', this_id, 'version', c.version, 'eventId', ev,
    'changes', ch, 'created', creating, 'unchanged', false);
END
$$;

-- ---------------------------------------------------------------- switch, undo, delete (§11.3, §11.4)

CREATE OR REPLACE FUNCTION app_switch_coupon(target uuid, turn_on boolean, expected integer, key uuid, step text,
  undo_seconds integer DEFAULT 10) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  c coupons%ROWTYPE;
  e coupon_events%ROWTYPE;
  ev uuid;
  undo timestamp(3) := app_now() + make_interval(secs => least(greatest(coalesce(undo_seconds, 10), 1), 10));
BEGIN
  IF app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('coupon-switch:' || key::text, 0));
  SELECT * INTO e FROM coupon_events WHERE idempotency_key = key;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'couponId', e.coupon_id, 'eventId', e.id, 'kind', e.kind,
      'undoUntil', app_iso(e.undo_until), 'version', e.version);
  END IF;
  SELECT * INTO c FROM coupons WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF c.is_store_credit OR c.owner_user_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'store-credit');
  END IF;
  IF c.version <> expected THEN
    RETURN jsonb_build_object('outcome', 'stale', 'version', c.version, 'latest', app_coupon_latest(target));
  END IF;
  IF turn_on THEN
    IF c.ends_at IS NOT NULL AND c.ends_at <= now_ THEN
      RETURN jsonb_build_object('outcome', 'ended', 'endsAt', app_iso(c.ends_at), 'code', c.code);
    END IF;
    IF c.is_active THEN
      RETURN jsonb_build_object('outcome', 'state', 'isActive', true, 'latest', app_coupon_latest(target));
    END IF;
    UPDATE coupons SET is_active = true, disabled_at = NULL, disabled_by = NULL, version = version + 1,
      updated_by = app_user_id(), updated_at = now_
    WHERE id = target RETURNING * INTO c;
    ev := app_coupon_event(target, 'switched-on', c.version, '[]', step, NULL, NULL, key);
    undo := NULL;
  ELSE
    IF NOT c.is_active THEN
      RETURN jsonb_build_object('outcome', 'state', 'isActive', false, 'latest', app_coupon_latest(target));
    END IF;
    UPDATE coupons SET is_active = false, disabled_at = now_, disabled_by = app_user_id(), version = version + 1,
      updated_by = app_user_id(), updated_at = now_
    WHERE id = target RETURNING * INTO c;
    ev := app_coupon_event(target, 'switched-off', c.version, '[]', 'none', undo, NULL, key);
  END IF;
  RETURN jsonb_build_object('outcome', 'done', 'couponId', target, 'eventId', ev, 'version', c.version,
    'undoUntil', app_iso(undo), 'code', c.code, 'isActive', c.is_active);
END
$$;

CREATE OR REPLACE FUNCTION app_undo_coupon_switch(target uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  e coupon_events%ROWTYPE;
  c coupons%ROWTYPE;
  ev uuid;
BEGIN
  IF app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  SELECT * INTO e FROM coupon_events WHERE id = target;
  IF NOT FOUND OR e.kind <> 'switched-off' THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF e.actor_id IS DISTINCT FROM app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'not-yours');
  END IF;
  SELECT * INTO c FROM coupons WHERE id = e.coupon_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM coupon_events WHERE undo_of = target) THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'couponId', c.id, 'version', c.version, 'code', c.code);
  END IF;
  IF e.undo_until IS NULL OR now_ > e.undo_until THEN
    RETURN jsonb_build_object('outcome', 'window-over');
  END IF;
  IF c.version <> e.version THEN
    RETURN jsonb_build_object('outcome', 'state', 'latest', app_coupon_latest(c.id));
  END IF;
  IF c.ends_at IS NOT NULL AND c.ends_at <= now_ THEN
    RETURN jsonb_build_object('outcome', 'ended', 'endsAt', app_iso(c.ends_at), 'code', c.code);
  END IF;
  UPDATE coupons SET is_active = true, disabled_at = NULL, disabled_by = NULL, version = version + 1,
    updated_by = app_user_id(), updated_at = now_
  WHERE id = c.id RETURNING * INTO c;
  ev := app_coupon_event(c.id, 'undone', c.version, '[]', 'none', NULL, target);
  RETURN jsonb_build_object('outcome', 'done', 'couponId', c.id, 'eventId', ev, 'version', c.version, 'code', c.code);
END
$$;

CREATE OR REPLACE FUNCTION app_delete_coupon(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  c coupons%ROWTYPE;
BEGIN
  IF app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  SELECT * INTO c FROM coupons WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF c.is_store_credit OR c.owner_user_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'store-credit');
  END IF;
  IF c.version <> expected THEN
    RETURN jsonb_build_object('outcome', 'stale', 'version', c.version, 'latest', app_coupon_latest(target));
  END IF;
  IF c.used_count > 0
    OR EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = target)
    OR EXISTS (SELECT 1 FROM orders o WHERE o.coupon_id = target)
    OR EXISTS (SELECT 1 FROM campaigns k WHERE k.coupon_id = target)
    OR EXISTS (SELECT 1 FROM campaign_versions v WHERE v.coupon_id = target) THEN
    RETURN jsonb_build_object('outcome', 'in-use');
  END IF;
  DELETE FROM coupons WHERE id = target;
  RETURN jsonb_build_object('outcome', 'done', 'couponId', target, 'code', c.code);
END
$$;

-- ---------------------------------------------------------------- views (§21.2)

-- One row per use of a public code (A115): the order, the discount, the customer, masked for the
-- demo admin. Store credit is left out.
CREATE VIEW coupon_use_directory WITH (security_barrier = true) AS
SELECT
  r.id AS redemption_id,
  r.coupon_id,
  r.order_id,
  o.number AS order_number,
  o.status::text AS order_status,
  o.cancel_reason,
  o.payment_method::text AS payment_method,
  o.placed_at,
  o.created_at AS order_created_at,
  o.total_cents,
  o.discount_cents AS food_discount_cents,
  o.delivery_discount_cents,
  r.discount_cents,
  r.status::text AS redemption_status,
  r.created_at,
  CASE WHEN m.masked THEN NULL ELSE r.user_id END AS user_id,
  CASE WHEN m.masked THEN mask_name(u.name) ELSE u.name END AS customer_name,
  CASE WHEN m.masked THEN false ELSE coalesce(u.banned, false) END AS banned,
  m.masked,
  NOT EXISTS (
    SELECT 1 FROM orders p
    WHERE p.user_id = o.user_id AND p.id <> o.id AND p.placed_at IS NOT NULL
      AND p.status NOT IN ('CANCELLED', 'FAILED')
      AND p.placed_at < coalesce(o.placed_at, o.created_at)
  ) AS first_order
FROM coupon_redemptions r
JOIN coupons c ON c.id = r.coupon_id
JOIN orders o ON o.id = r.order_id
JOIN users u ON u.id = r.user_id
CROSS JOIN LATERAL (SELECT app_masks_owner(r.user_id) AS masked) m
WHERE NOT c.is_store_credit
  AND (SELECT app_role()) IN ('system', 'admin', 'support');

-- Store credit, read-only (A116): never the code, only its last four.
CREATE VIEW store_credit_directory WITH (security_barrier = true) AS
SELECT
  c.id AS coupon_id,
  CASE WHEN m.masked THEN NULL ELSE c.owner_user_id END AS user_id,
  CASE WHEN m.masked THEN mask_name(u.name) ELSE u.name END AS customer_name,
  m.masked,
  c.value AS cents,
  CASE
    WHEN c.removed_at IS NOT NULL THEN 'removed'
    WHEN lr.status = 'REDEEMED' THEN 'used'
    WHEN lr.status = 'RESERVED' THEN 'on-hold'
    WHEN c.ends_at IS NOT NULL AND c.ends_at <= app_now() THEN 'expired'
    ELSE 'available' END AS status,
  lr.order_id AS use_order_id,
  lo.number AS use_order_number,
  c.source_order_id,
  so.number AS source_order_number,
  coalesce(c.refund_case_id, pc.refund_case_id) AS case_id,
  sc.number AS case_number,
  pc.value AS parent_cents,
  c.ends_at,
  c.removed_at,
  c.removed_reason,
  right(c.code, 4) AS last4,
  c.created_at
FROM coupons c
JOIN users u ON u.id = c.owner_user_id
CROSS JOIN LATERAL (SELECT app_masks_owner(c.owner_user_id) AS masked) m
LEFT JOIN LATERAL (
  SELECT r.status, r.order_id FROM coupon_redemptions r
  WHERE r.coupon_id = c.id AND r.status IN ('RESERVED', 'REDEEMED')
  ORDER BY r.created_at DESC LIMIT 1
) lr ON true
LEFT JOIN orders lo ON lo.id = lr.order_id
LEFT JOIN orders so ON so.id = c.source_order_id
LEFT JOIN coupons pc ON pc.id = c.parent_coupon_id
LEFT JOIN support_cases sc ON sc.id = coalesce(c.refund_case_id, pc.refund_case_id)
WHERE c.is_store_credit
  AND ((SELECT app_role()) = 'system'
    OR ((SELECT app_role()) IN ('admin', 'support')
      AND (NOT (SELECT app_is_demo()) OR app_shown_to_demo(c.owner_user_id))));

-- ---------------------------------------------------------------- row-level security (§21.2)

ALTER TABLE "campaign_versions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY campaign_versions_read ON "campaign_versions" FOR SELECT
  USING ((SELECT app_role()) IN ('admin', 'content_editor', 'system'));
ALTER TABLE "campaign_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY campaign_events_read ON "campaign_events" FOR SELECT
  USING ((SELECT app_role()) IN ('admin', 'content_editor', 'system'));
ALTER TABLE "coupon_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY coupon_events_read ON "coupon_events" FOR SELECT
  USING ((SELECT app_role()) IN ('admin', 'support', 'system'));

-- Drafts, scheduled, paused and ended campaigns never reach a visitor's read (T18).
ALTER TABLE "campaigns" ENABLE ROW LEVEL SECURITY;
CREATE POLICY campaigns_read ON "campaigns" FOR SELECT
  USING ((SELECT app_role()) IN ('admin', 'content_editor', 'support', 'system')
    OR (published_at IS NOT NULL AND paused_at IS NULL AND ended_early_at IS NULL
      AND starts_at <= (SELECT app_now()) AND ends_at > (SELECT app_now())));

-- Coupons are written by the definer functions; the platform counts uses (F4).
DROP POLICY coupons_insert ON "coupons";
DROP POLICY coupons_update ON "coupons";
DROP POLICY coupons_delete ON "coupons";
CREATE POLICY coupons_update ON "coupons" FOR UPDATE
  USING ((SELECT app_role()) = 'system')
  WITH CHECK ((SELECT app_role()) = 'system');

-- ---------------------------------------------------------------- grants (three roles)

REVOKE ALL ON FUNCTION app_iso(timestamp(3)), app_utc(text), app_respace_priorities("CampaignPlacement"),
  app_campaign_status(campaigns, timestamp(3)), app_coupon_status(coupons, timestamp(3)), app_coupon_terms(coupons),
  app_jsonb_changes(jsonb, jsonb), campaigns_guard_delete(), promotion_history_immutable(), coupons_note_used_up(),
  app_staff_names(uuid[]), app_promo_actor(), app_campaign_event(uuid, text, integer, jsonb, timestamp(3), uuid, uuid),
  app_campaign_version(campaigns, text, text[], integer, uuid, uuid), app_campaign_ended(campaigns),
  app_campaign_latest(uuid), app_dish_slug_ok(text), app_save_campaign(jsonb),
  app_campaign_quick(uuid, text, uuid, integer), app_undo_campaign(uuid), app_delete_campaign_draft(uuid, integer),
  app_campaign_start(uuid, integer), app_campaign_end(uuid, integer),
  app_coupon_event(uuid, text, integer, jsonb, text, timestamp(3), uuid, uuid), app_coupon_latest(uuid),
  app_coupon_taken(text), app_save_coupon(jsonb), app_switch_coupon(uuid, boolean, integer, uuid, text, integer),
  app_undo_coupon_switch(uuid), app_delete_coupon(uuid, integer)
  FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_iso(timestamp(3)), app_utc(text), app_campaign_status(campaigns, timestamp(3)),
      app_coupon_status(coupons, timestamp(3)), app_coupon_terms(coupons), app_staff_names(uuid[]),
      app_dish_slug_ok(text), app_save_campaign(jsonb), app_campaign_quick(uuid, text, uuid, integer),
      app_undo_campaign(uuid), app_delete_campaign_draft(uuid, integer), app_campaign_start(uuid, integer),
      app_campaign_end(uuid, integer), app_save_coupon(jsonb),
      app_switch_coupon(uuid, boolean, integer, uuid, text, integer), app_undo_coupon_switch(uuid),
      app_delete_coupon(uuid, integer)
      TO foodz_app;
    REVOKE ALL ON "campaign_versions", "campaign_events", "coupon_events", coupon_use_directory,
      store_credit_directory FROM foodz_app;
    GRANT SELECT ON "campaign_versions", "campaign_events", "coupon_events", coupon_use_directory,
      store_credit_directory TO foodz_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "campaigns", "_CampaignToMenuItem" FROM foodz_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "coupons" FROM foodz_app;
    GRANT UPDATE ("used_count", "updated_at") ON "coupons" TO foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON "campaign_versions", "campaign_events", "coupon_events", coupon_use_directory,
      store_credit_directory FROM foodz_readonly;
  END IF;
END
$$;

-- ---------------------------------------------------------------- the storefront's banner pictures

-- Visitors can't read uploads; the storefront snapshot needs the key of a live campaign's
-- uploaded picture, and only while that upload is a ready public banner.
CREATE OR REPLACE FUNCTION app_campaign_pictures(ids uuid[]) RETURNS TABLE (campaign_id uuid, key text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT c.id, u.key
    FROM campaigns c
    JOIN uploads u ON u.id = c.image_upload_id
    WHERE c.id = ANY (ids)
      AND c.published_at IS NOT NULL AND c.paused_at IS NULL AND c.ended_early_at IS NULL
      AND c.starts_at <= app_now() AND c.ends_at > app_now()
      AND u.purpose = 'BANNER' AND u.bucket = 'PUBLIC' AND u.status = 'READY'
  $$;

REVOKE ALL ON FUNCTION app_campaign_pictures(uuid[]) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_campaign_pictures(uuid[]) TO foodz_app;
  END IF;
END
$$;
