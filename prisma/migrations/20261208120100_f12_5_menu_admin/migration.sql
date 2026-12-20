-- F12.5: the menu admin. A dish gains drafts, hiding, a content version, a place in its tab, tags,
-- photo rows with credits, old addresses and an append-only history; "on the menu" becomes one
-- generated column every reader uses. Every dish write goes through a SECURITY DEFINER function:
-- the app role reads the menu under row-level security and writes only the kitchen's switch.

-- ---------------------------------------------------------------- enums

CREATE TYPE "DishTag" AS ENUM ('VEGETARIAN', 'VEGAN', 'SPICY');
CREATE TYPE "PhotoMadeAs" AS ENUM ('CUTOUT', 'CIRCLE', 'SEEDED');
CREATE TYPE "PhotoCreditSource" AS ENUM ('OWN', 'UNSPLASH', 'PEXELS', 'FLICKR', 'WIKIMEDIA', 'OTHER');
-- Only licenses the menu can use are stored; the refused ones are answered with words (design B1).
CREATE TYPE "PhotoLicense" AS ENUM ('UNSPLASH', 'PEXELS', 'CC0_1_0', 'CC_BY_2_0', 'CC_BY_4_0');

-- ---------------------------------------------------------------- pure helpers

-- A new dish address: lowercase words joined by single hyphens, 2 to 60 characters. Older
-- addresses may be up to 100 (app_dish_slug_ok, F1's limit) and are still read.
CREATE OR REPLACE FUNCTION app_dish_address_ok(slug text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT slug IS NOT NULL AND char_length(slug) BETWEEN 2 AND 60 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' $$;

-- A credit link: https, a host with a dot, no user info, no spaces, control or invisible format
-- characters, at most 2048 characters. `@` is allowed after the host (unsplash.com/@name).
CREATE OR REPLACE FUNCTION app_credit_link_ok(link text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT link IS NULL OR (char_length(link) <= 2048
      AND link ~ '^https://[^/?#@.[:space:][:cntrl:]]+(\.[^/?#@.[:space:][:cntrl:]]+)+(:[0-9]+)?([/?#][^[:space:][:cntrl:]]*)?$'
      AND link !~ '[­؜᠎​-‏‪-‮⁠-⁤⁦-⁯﻿]')
  $$;

-- A photo address: a site path (seeded photos) or an address in the public bucket: https, or
-- plain http on this machine only (any loopback address: the local storage the dev stack and the
-- tests use).
CREATE OR REPLACE FUNCTION app_photo_url_ok(url text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT url IS NOT NULL AND char_length(url) <= 2048
      AND url ~ '^(/(?![/\\])[A-Za-z0-9/_.%-]+|https://[^[:space:][:cntrl:]]+|http://(127(\.[0-9]{1,3}){3}|localhost)(:[0-9]{1,5})?/[^[:space:][:cntrl:]]*)$'
  $$;

-- Text a person typed: no control characters, and none of the direction overrides and isolates
-- (U+202A to U+202E, U+2066 to U+2069) that make text read in another order than it is stored.
CREATE OR REPLACE FUNCTION app_plain_text_ok(t text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT t IS NULL OR t !~ '[[:cntrl:]\u202A-\u202E\u2066-\u2069]' $$;

-- Deployment facts the functions check against, written by the migrator only (prisma/seed.ts,
-- from the migration task's environment): `photo_base`, the public storage's address that every
-- uploaded photo's address starts with, and `deployment`. The app role can't read or change them.
CREATE TABLE "app_settings" (
  "name" TEXT NOT NULL PRIMARY KEY CHECK ("name" IN ('photo_base', 'deployment')),
  "value" TEXT NOT NULL CHECK (char_length("value") BETWEEN 1 AND 2048),
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE "app_settings" ENABLE ROW LEVEL SECURITY;

-- An uploaded photo's address (security S3): this site's public storage and the upload's key,
-- exactly. Plain http is this machine's storage only (a loopback address), and never in
-- production. No setting, no new photo.
CREATE OR REPLACE FUNCTION app_upload_url_ok(url text, upload_key text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT url IS NOT NULL AND upload_key IS NOT NULL AND EXISTS (
      SELECT 1 FROM app_settings b
      WHERE b.name = 'photo_base'
        AND url = rtrim(b.value, '/') || '/' || upload_key
        AND (b.value ~ '^https://[^/?#@[:space:][:cntrl:]]+(/|$)'
          OR (b.value ~ '^http://(127(\.[0-9]{1,3}){3}|localhost)(:[0-9]{1,5})?(/|$)'
            AND NOT EXISTS (SELECT 1 FROM app_settings p WHERE p.name = 'deployment' AND p.value = 'production'))))
  $$;

-- The dish a site path points at: /menu/<slug>, with an optional query or fragment.
CREATE OR REPLACE FUNCTION app_href_dish_slug(href text) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT substring(href FROM '^/menu/([a-z0-9]+(?:-[a-z0-9]+)*)/?(?:[?#].*)?$') $$;

-- The 10-second Undo (A137.3); shorter only under the test timing flag, never longer.
CREATE OR REPLACE FUNCTION app_dish_undo_until(undo_seconds integer) RETURNS timestamp(3)
  LANGUAGE sql STABLE
  AS $$ SELECT app_now() + make_interval(secs => least(greatest(coalesce(undo_seconds, 10), 1), 10)) $$;

-- ---------------------------------------------------------------- menu_items: columns (§1.1)

ALTER TABLE "menu_items"
  ADD COLUMN "published_at" TIMESTAMP(3),
  ADD COLUMN "on_menu_since" TIMESTAMP(3),
  ADD COLUMN "hidden_at" TIMESTAMP(3),
  ADD COLUMN "hidden_by" UUID,
  ADD COLUMN "hidden_reason" TEXT,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "tags" "DishTag"[] NOT NULL DEFAULT ARRAY[]::"DishTag"[],
  ADD COLUMN "created_by" UUID,
  ADD COLUMN "updated_by" UUID,
  ADD COLUMN "edited_at" TIMESTAMP(3) NOT NULL DEFAULT app_now();

-- The one rule (§3): put on the menu, and not hidden.
ALTER TABLE "menu_items"
  ADD COLUMN "on_menu" BOOLEAN NOT NULL GENERATED ALWAYS AS ("published_at" IS NOT NULL AND "hidden_at" IS NULL) STORED;

ALTER TABLE "menu_items"
  ADD CONSTRAINT "menu_items_hidden_by_fkey" FOREIGN KEY ("hidden_by") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_items_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_items_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_items_hidden_published" CHECK ("hidden_at" IS NULL OR "published_at" IS NOT NULL),
  ADD CONSTRAINT "menu_items_hidden_fields" CHECK ("hidden_at" IS NOT NULL OR ("hidden_by" IS NULL AND "hidden_reason" IS NULL)),
  ADD CONSTRAINT "menu_items_tags_count" CHECK (cardinality("tags") <= 3),
  ADD CONSTRAINT "menu_items_vegan_vegetarian" CHECK (NOT ('VEGAN' = ANY ("tags")) OR 'VEGETARIAN' = ANY ("tags"));

-- ---------------------------------------------------------------- uploads (§1.7)

ALTER TABLE "uploads"
  ADD COLUMN "derived_from" UUID,
  ADD COLUMN "shape" TEXT;
ALTER TABLE "uploads"
  ADD CONSTRAINT "uploads_derived_from_fkey" FOREIGN KEY ("derived_from") REFERENCES "uploads"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "uploads_shape" CHECK ("shape" IN ('cutout', 'circle'));
-- A source is cropped to a circle once; a second press answers the same crop.
CREATE UNIQUE INDEX "uploads_derived_from_key" ON "uploads"("derived_from");
ALTER TABLE "uploads" DROP CONSTRAINT "uploads_reject_code";
ALTER TABLE "uploads"
  ADD CONSTRAINT "uploads_reject_code" CHECK ("reject_code" IN ('TOO_LARGE', 'BAD_TYPE', 'UNREADABLE', 'NOT_RECEIVED', 'TOO_SMALL'));

-- ---------------------------------------------------------------- menu_item_photos (§1.3)

CREATE TABLE "menu_item_photos" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "menu_item_id" UUID NOT NULL,
  "position" SMALLINT,
  "url" TEXT NOT NULL,
  "upload_id" UUID,
  "made_as" "PhotoMadeAs" NOT NULL,
  "alt" TEXT,
  "decorative" BOOLEAN NOT NULL DEFAULT false,
  "credit_source" "PhotoCreditSource",
  "credit_author" TEXT,
  "credit_author_url" TEXT,
  "credit_original_url" TEXT,
  "credit_title" TEXT,
  "credit_license" "PhotoLicense",
  "added_by" UUID,
  "added_at" TIMESTAMP(3) NOT NULL,
  "removed_at" TIMESTAMP(3),
  "removed_by" UUID,
  "file_deleted_at" TIMESTAMP(3),
  CONSTRAINT "menu_item_photos_pkey" PRIMARY KEY ("id"),
  -- Deferred, so a reorder is one statement.
  CONSTRAINT "menu_item_photos_position_key" UNIQUE ("menu_item_id", "position") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT "menu_item_photos_position" CHECK (("removed_at" IS NULL) = ("position" IS NOT NULL)
    AND ("position" IS NULL OR "position" BETWEEN 1 AND 6)),
  CONSTRAINT "menu_item_photos_url" CHECK (app_photo_url_ok("url")),
  CONSTRAINT "menu_item_photos_made_as" CHECK (("made_as" = 'SEEDED') = ("upload_id" IS NULL)),
  CONSTRAINT "menu_item_photos_alt" CHECK (NOT ("decorative" AND "alt" IS NOT NULL) AND char_length("alt") <= 150),
  CONSTRAINT "menu_item_photos_credit_lengths" CHECK (char_length("credit_author") <= 60
    AND char_length("credit_title") <= 100),
  CONSTRAINT "menu_item_photos_credit_links" CHECK (app_credit_link_ok("credit_author_url")
    AND app_credit_link_ok("credit_original_url")),
  CONSTRAINT "menu_item_photos_credit_shape" CHECK (CASE
    WHEN "credit_source" IS NULL THEN "credit_author" IS NULL AND "credit_author_url" IS NULL
      AND "credit_original_url" IS NULL AND "credit_title" IS NULL AND "credit_license" IS NULL
    WHEN "credit_source" = 'OWN' THEN "credit_author" = 'Foodz' AND "credit_author_url" IS NULL
      AND "credit_original_url" IS NULL AND "credit_license" IS NULL
    WHEN "credit_source" = 'UNSPLASH' THEN "credit_license" = 'UNSPLASH'
    WHEN "credit_source" = 'PEXELS' THEN "credit_license" = 'PEXELS'
    ELSE "credit_license" IN ('CC0_1_0', 'CC_BY_2_0', 'CC_BY_4_0') END
    AND ("credit_license" NOT IN ('CC_BY_2_0', 'CC_BY_4_0') OR "credit_title" IS NOT NULL)
    AND ("credit_source" IS NULL OR "credit_source" = 'OWN' OR ("credit_original_url" IS NOT NULL AND "credit_author" IS NOT NULL))),
  -- A seeded photo carries the credit of its original when the seed's photo list has one; it is
  -- never our own.
  CONSTRAINT "menu_item_photos_seeded_credit" CHECK ("made_as" <> 'SEEDED' OR "credit_source" IS DISTINCT FROM 'OWN')
);
CREATE INDEX "menu_item_photos_upload_id_idx" ON "menu_item_photos"("upload_id");
-- The daily cleanup's queue (§6.5).
CREATE INDEX "menu_item_photos_removed_idx" ON "menu_item_photos"("removed_at")
  WHERE "removed_at" IS NOT NULL AND "file_deleted_at" IS NULL;
ALTER TABLE "menu_item_photos"
  ADD CONSTRAINT "menu_item_photos_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_item_photos_upload_id_fkey" FOREIGN KEY ("upload_id") REFERENCES "uploads"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_item_photos_added_by_fkey" FOREIGN KEY ("added_by") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_item_photos_removed_by_fkey" FOREIGN KEY ("removed_by") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------- menu_item_old_slugs (§1.4)

CREATE TABLE "menu_item_old_slugs" (
  "slug" TEXT NOT NULL,
  "menu_item_id" UUID NOT NULL,
  "replaced_at" TIMESTAMP(3) NOT NULL,
  "replaced_by" UUID,
  CONSTRAINT "menu_item_old_slugs_pkey" PRIMARY KEY ("slug"),
  -- An old address was a current one, so it may have F1's longer form.
  CONSTRAINT "menu_item_old_slugs_slug" CHECK (app_dish_slug_ok("slug") AND char_length("slug") >= 2)
);
CREATE INDEX "menu_item_old_slugs_menu_item_id_idx" ON "menu_item_old_slugs"("menu_item_id");
ALTER TABLE "menu_item_old_slugs"
  ADD CONSTRAINT "menu_item_old_slugs_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_item_old_slugs_replaced_by_fkey" FOREIGN KEY ("replaced_by") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------- menu_item_events (§1.5)

CREATE TABLE "menu_item_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "menu_item_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "changes" JSONB NOT NULL DEFAULT '{}',
  "step_up" TEXT,
  "source" TEXT,
  "actor_kind" TEXT NOT NULL,
  "actor_id" UUID,
  "actor_name" TEXT NOT NULL,
  "actor_role" TEXT NOT NULL,
  "undo_until" TIMESTAMP(3),
  "undo_of" UUID,
  -- Set on the first row a press writes; the press's other rows share its version or batch.
  "idempotency_key" UUID,
  "at" TIMESTAMP(3) NOT NULL,
  -- One press writes several rows at the same "at"; this orders them as written.
  "seq" BIGSERIAL NOT NULL,
  CONSTRAINT "menu_item_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "menu_item_events_kind" CHECK ("kind" IN ('seeded', 'created', 'duplicated', 'saved', 'address-changed',
    'photo-added', 'photo-removed', 'photo-restored', 'photo-cover', 'price-changed', 'put-on', 'hidden', 'put-back',
    'sold-out', 'back-on', 'moved', 'undone')),
  CONSTRAINT "menu_item_events_step_up" CHECK ("step_up" IN ('entered', 'window')),
  CONSTRAINT "menu_item_events_source" CHECK ("source" IN ('menu-admin', 'board', 'refusal')),
  CONSTRAINT "menu_item_events_actor" CHECK ("actor_kind" IN ('staff', 'system', 'seed'))
);
CREATE INDEX "menu_item_events_dish_idx" ON "menu_item_events"("menu_item_id", "at" DESC, "seq" DESC);
CREATE UNIQUE INDEX "menu_item_events_undo_of_key" ON "menu_item_events"("undo_of");
CREATE UNIQUE INDEX "menu_item_events_idempotency_key_key" ON "menu_item_events"("idempotency_key");
ALTER TABLE "menu_item_events"
  ADD CONSTRAINT "menu_item_events_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_item_events_undo_of_fkey" FOREIGN KEY ("undo_of") REFERENCES "menu_item_events"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TRIGGER menu_item_events_immutable BEFORE UPDATE ON "menu_item_events"
  FOR EACH ROW EXECUTE FUNCTION promotion_history_immutable();

-- ---------------------------------------------------------------- menu_orders (§1.6)

CREATE TABLE "menu_orders" (
  "cuisine" "Cuisine" NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_by" UUID,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT app_now(),
  CONSTRAINT "menu_orders_pkey" PRIMARY KEY ("cuisine")
);
ALTER TABLE "menu_orders"
  ADD CONSTRAINT "menu_orders_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
INSERT INTO "menu_orders" ("cuisine", "version", "updated_at")
SELECT c, 1, app_now() FROM unnest(enum_range(NULL::"Cuisine")) c;

-- ---------------------------------------------------------------- backfill (§1.8)

UPDATE "menu_items" SET "published_at" = "created_at", "on_menu_since" = "created_at", "edited_at" = "updated_at";

UPDATE "menu_items" m SET "position" = r.n * 1024
FROM (SELECT id, row_number() OVER (PARTITION BY cuisine ORDER BY title, id) AS n FROM "menu_items") r
WHERE r.id = m.id;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT m.slug, i.url FROM "menu_items" m, unnest(m.images) AS i(url) WHERE NOT app_photo_url_ok(i.url) LOOP
    RAISE NOTICE 'Left out of the photos of %: %', r.slug, r.url;
  END LOOP;
END
$$;

INSERT INTO "menu_item_photos" ("menu_item_id", "position", "url", "made_as", "decorative", "added_at")
SELECT s.menu_item_id, s.n, s.url, 'SEEDED', s.n = 1, s.created_at
FROM (
  SELECT m.id AS menu_item_id, m.created_at, i.url, row_number() OVER (PARTITION BY m.id ORDER BY i.k) AS n
  FROM "menu_items" m, unnest(m.images) WITH ORDINALITY AS i(url, k)
  WHERE app_photo_url_ok(i.url)
) s
WHERE s.n <= 6;

UPDATE "menu_items" m SET "images" = coalesce(
  (SELECT array_agg(p.url ORDER BY p."position") FROM "menu_item_photos" p
   WHERE p.menu_item_id = m.id AND p.removed_at IS NULL), '{}');

INSERT INTO "menu_item_events" ("menu_item_id", "kind", "version", "actor_kind", "actor_name", "actor_role", "at")
SELECT id, 'seeded', 1, 'seed', 'the seed', 'seed', created_at FROM "menu_items";

-- New writes always obey these; rows from before the menu admin are checked by the build's first
-- step (the seed's 24 dishes do).
ALTER TABLE "menu_items"
  ADD CONSTRAINT "menu_items_price_range" CHECK ("price_cents" BETWEEN 50 AND 20000) NOT VALID,
  ADD CONSTRAINT "menu_items_prep_range" CHECK ("prep_minutes" BETWEEN 5 AND 90) NOT VALID,
  ADD CONSTRAINT "menu_items_title_length" CHECK (char_length("title") BETWEEN 2 AND 50) NOT VALID,
  ADD CONSTRAINT "menu_items_slug_form" CHECK (app_dish_address_ok("slug")) NOT VALID,
  ADD CONSTRAINT "menu_items_description_length" CHECK (char_length("description") BETWEEN 20 AND 500) NOT VALID,
  ADD CONSTRAINT "menu_items_flavors_count" CHECK (cardinality("flavors") <= 8) NOT VALID,
  ADD CONSTRAINT "menu_items_hidden_reason_length" CHECK (char_length("hidden_reason") <= 200) NOT VALID,
  -- A draft is never sold out (A123.6, A134.4).
  ADD CONSTRAINT "menu_items_draft_available" CHECK ("published_at" IS NOT NULL
    OR ("is_available" AND "sold_out_at" IS NULL)) NOT VALID;

-- "Pho Bo" and "Phở Bò" are the same name (H2.3).
CREATE UNIQUE INDEX "menu_items_title_key" ON "menu_items" (lower(foodz_unaccent("title")));
CREATE INDEX "menu_items_on_menu_order" ON "menu_items" ("cuisine", "position") WHERE "on_menu";

-- ---------------------------------------------------------------- state, actor, history

-- §1.2, repeated by the generated column.
CREATE OR REPLACE FUNCTION app_dish_state_of(m menu_items) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT CASE WHEN m.published_at IS NULL THEN 'draft' WHEN m.hidden_at IS NOT NULL THEN 'hidden' ELSE 'on' END
  $$;

-- Who a history row names: the platform, the seed (a script with no signed-in person), or staff.
CREATE OR REPLACE FUNCTION app_dish_actor() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT CASE
      WHEN app_role() = 'system' THEN jsonb_build_object('kind', 'system', 'id', NULL, 'name', 'Foodz (automatic)',
        'role', 'system')
      WHEN app_user_id() IS NULL THEN jsonb_build_object('kind', 'seed', 'id', NULL, 'name', 'the seed', 'role', 'seed')
      ELSE app_promo_actor() END
  $$;

CREATE OR REPLACE FUNCTION app_dish_event(target uuid, k text, ver integer, ch jsonb DEFAULT '{}',
  undo timestamp(3) DEFAULT NULL, undoes uuid DEFAULT NULL, key uuid DEFAULT NULL, step text DEFAULT NULL,
  src text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  a jsonb := app_dish_actor();
  made uuid;
BEGIN
  INSERT INTO menu_item_events (menu_item_id, kind, version, changes, step_up, source, actor_kind, actor_id,
    actor_name, actor_role, undo_until, undo_of, idempotency_key, at)
  VALUES (target, k, ver, coalesce(ch, '{}'), step, src, a ->> 'kind', (a ->> 'id')::uuid, a ->> 'name',
    a ->> 'role', undo, undoes, key, app_now())
  RETURNING id INTO made;
  RETURN made;
END
$$;

-- The newest change on a dish, for the words of a refused write ("Taylor Brooks saved it at …").
CREATE OR REPLACE FUNCTION app_dish_latest(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('kind', e.kind, 'actorId', e.actor_id, 'actorName', e.actor_name,
      'actorRole', e.actor_role, 'actorKind', e.actor_kind, 'at', app_iso(e.at), 'version', m.version,
      'state', app_dish_state_of(m), 'priceCents', m.price_cents)
    FROM menu_items m
    LEFT JOIN LATERAL (SELECT * FROM menu_item_events x WHERE x.menu_item_id = m.id
      ORDER BY x.at DESC, x.seq DESC LIMIT 1) e ON true
    WHERE m.id = target
  $$;

CREATE OR REPLACE FUNCTION app_dish_brief(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('dishId', m.id, 'version', m.version, 'state', app_dish_state_of(m), 'slug', m.slug,
      'title', m.title, 'cuisine', m.cuisine, 'priceCents', m.price_cents, 'onMenu', m.on_menu)
    FROM menu_items m WHERE m.id = target
  $$;

-- The end of a tab: after every dish on the menu in that category.
CREATE OR REPLACE FUNCTION app_dish_end_position(c "Cuisine", except_id uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT coalesce(max("position"), 0) + 1024 FROM menu_items WHERE cuisine = c AND on_menu AND id <> except_id
  $$;

-- The live photos in order, as a save compares them and History shows them.
CREATE OR REPLACE FUNCTION app_dish_photo_list(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'alt', p.alt, 'decorative', p.decorative,
      'source', p.credit_source, 'author', p.credit_author, 'authorUrl', p.credit_author_url,
      'originalUrl', p.credit_original_url, 'title', p.credit_title, 'license', p.credit_license)
      ORDER BY p."position"), '[]')
    FROM menu_item_photos p WHERE p.menu_item_id = target AND p.removed_at IS NULL
  $$;

CREATE OR REPLACE FUNCTION app_dish_sync_images(target uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public
  AS $$
    UPDATE menu_items m SET images = coalesce((SELECT array_agg(p.url ORDER BY p."position")
      FROM menu_item_photos p WHERE p.menu_item_id = m.id AND p.removed_at IS NULL), '{}')
    WHERE m.id = target
  $$;

-- `{ field: [old, new] }` for the content fields of a save (§1.5).
CREATE OR REPLACE FUNCTION app_dish_changes(a menu_items, b menu_items) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT jsonb_strip_nulls(jsonb_build_object(
      'title', CASE WHEN a.title IS DISTINCT FROM b.title THEN jsonb_build_array(a.title, b.title) END,
      'slug', CASE WHEN a.slug IS DISTINCT FROM b.slug THEN jsonb_build_array(a.slug, b.slug) END,
      'description', CASE WHEN a.description IS DISTINCT FROM b.description
        THEN jsonb_build_array(a.description, b.description) END,
      'cuisine', CASE WHEN a.cuisine IS DISTINCT FROM b.cuisine THEN jsonb_build_array(a.cuisine, b.cuisine) END,
      'priceCents', CASE WHEN a.price_cents IS DISTINCT FROM b.price_cents
        THEN jsonb_build_array(a.price_cents, b.price_cents) END,
      'prepMinutes', CASE WHEN a.prep_minutes IS DISTINCT FROM b.prep_minutes
        THEN jsonb_build_array(a.prep_minutes, b.prep_minutes) END,
      'flavors', CASE WHEN coalesce(a.flavors, '{}') IS DISTINCT FROM coalesce(b.flavors, '{}')
        THEN jsonb_build_array(to_jsonb(coalesce(a.flavors, '{}')), to_jsonb(coalesce(b.flavors, '{}'))) END,
      'tags', CASE WHEN a.tags IS DISTINCT FROM b.tags THEN jsonb_build_array(to_jsonb(a.tags), to_jsonb(b.tags)) END,
      'isSpecial', CASE WHEN a.is_special IS DISTINCT FROM b.is_special
        THEN jsonb_build_array(a.is_special, b.is_special) END))
  $$;

-- What a dish still needs before it can be on the menu (A132.1, A131.4): `{ field, why, position? }`.
CREATE OR REPLACE FUNCTION app_dish_missing(d menu_items) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  missing jsonb := '[]';
  ph menu_item_photos%ROWTYPE;
BEGIN
  IF char_length(btrim(d.title)) < 2 THEN
    missing := missing || jsonb_build_object('field', 'title', 'why', 'title');
  END IF;
  IF d.price_cents IS NULL OR d.price_cents NOT BETWEEN 50 AND 20000 THEN
    missing := missing || jsonb_build_object('field', 'priceCents', 'why', 'price');
  END IF;
  IF char_length(btrim(d.description)) < 20 THEN
    missing := missing || jsonb_build_object('field', 'description', 'why', 'description');
  END IF;
  FOR ph IN SELECT * FROM menu_item_photos WHERE menu_item_id = d.id AND removed_at IS NULL ORDER BY "position" LOOP
    IF (ph."position" = 1 AND NOT ph.decorative AND ph.alt IS NULL)
      OR (ph."position" > 1 AND ph.made_as <> 'SEEDED' AND ph.alt IS NULL) THEN
      missing := missing || jsonb_build_object('field', 'photos.' || (ph."position" - 1) || '.alt', 'why', 'alt',
        'position', ph."position");
    END IF;
    IF ph.made_as <> 'SEEDED' AND ph.credit_source IS NULL THEN
      missing := missing || jsonb_build_object('field', 'photos.' || (ph."position" - 1) || '.credit', 'why', 'credit',
        'position', ph."position");
    END IF;
  END LOOP;
  IF d.is_special AND (SELECT count(*) FROM menu_items WHERE on_menu AND is_special AND id <> d.id) >= 6 THEN
    missing := missing || jsonb_build_object('field', 'isSpecial', 'why', 'specials');
  END IF;
  RETURN missing;
END
$$;

-- A credit's problems (§2.3), `at` naming the field ('photos.1.credit').
CREATE OR REPLACE FUNCTION app_credit_problems(cr jsonb, at text) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  AS $$
DECLARE
  src text := cr ->> 'source';
  lic text := nullif(cr ->> 'license', '');
  problems jsonb := '[]';
BEGIN
  IF src IS NULL OR src NOT IN ('OWN', 'UNSPLASH', 'PEXELS', 'FLICKR', 'WIKIMEDIA', 'OTHER') THEN
    RETURN jsonb_build_array(jsonb_build_object('field', at || '.source', 'code', 'PHOTO_CREDIT_REQUIRED',
      'why', 'source'));
  END IF;
  IF src = 'OWN' THEN
    RETURN problems;
  END IF;
  IF nullif(btrim(cr ->> 'author'), '') IS NULL OR char_length(cr ->> 'author') > 60 THEN
    problems := problems || jsonb_build_object('field', at || '.author', 'code', 'PHOTO_CREDIT_REQUIRED', 'why', 'author');
  ELSIF NOT app_plain_text_ok(cr ->> 'author') THEN
    problems := problems || jsonb_build_object('field', at || '.author', 'code', 'FIELD_NOT_ALLOWED', 'why', 'characters');
  END IF;
  IF NOT app_credit_link_ok(nullif(cr ->> 'authorUrl', '')) THEN
    problems := problems || jsonb_build_object('field', at || '.authorUrl', 'code', 'CREDIT_LINK_INVALID');
  END IF;
  IF nullif(cr ->> 'originalUrl', '') IS NULL THEN
    problems := problems || jsonb_build_object('field', at || '.originalUrl', 'code', 'PHOTO_CREDIT_REQUIRED',
      'why', 'original');
  ELSIF NOT app_credit_link_ok(cr ->> 'originalUrl') THEN
    problems := problems || jsonb_build_object('field', at || '.originalUrl', 'code', 'CREDIT_LINK_INVALID');
  END IF;
  IF char_length(cr ->> 'title') > 100 THEN
    problems := problems || jsonb_build_object('field', at || '.title', 'code', 'PHOTO_CREDIT_REQUIRED', 'why', 'title');
  ELSIF NOT app_plain_text_ok(cr ->> 'title') THEN
    problems := problems || jsonb_build_object('field', at || '.title', 'code', 'FIELD_NOT_ALLOWED', 'why', 'characters');
  END IF;
  IF src IN ('FLICKR', 'WIKIMEDIA', 'OTHER') THEN
    IF lic IS NULL THEN
      problems := problems || jsonb_build_object('field', at || '.license', 'code', 'LICENSE_NOT_ALLOWED',
        'why', 'missing');
    ELSIF lic NOT IN ('CC0_1_0', 'CC_BY_2_0', 'CC_BY_4_0') THEN
      problems := problems || jsonb_build_object('field', at || '.license', 'code', 'LICENSE_NOT_ALLOWED', 'why', lic);
    ELSIF lic IN ('CC_BY_2_0', 'CC_BY_4_0') AND nullif(btrim(cr ->> 'title'), '') IS NULL THEN
      problems := problems || jsonb_build_object('field', at || '.title', 'code', 'PHOTO_CREDIT_REQUIRED',
        'why', 'title');
    END IF;
  END IF;
  RETURN problems;
END
$$;

-- ---------------------------------------------------------------- addresses stay unique (§1.4)

-- A slug is one dish's current address or one dish's old address, never both, whoever writes.
-- A dish taking back one of its own old addresses frees that old row first.
CREATE OR REPLACE FUNCTION menu_items_slug_free() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('menu:names', 0));
  IF EXISTS (SELECT 1 FROM menu_item_old_slugs o WHERE o.slug = NEW.slug AND o.menu_item_id <> NEW.id) THEN
    RAISE EXCEPTION 'the address % used to belong to another dish', NEW.slug
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'menu_item_old_slugs_pkey';
  END IF;
  DELETE FROM menu_item_old_slugs o WHERE o.slug = NEW.slug AND o.menu_item_id = NEW.id;
  RETURN NEW;
END
$$;
CREATE TRIGGER menu_items_slug_free BEFORE INSERT OR UPDATE OF slug ON "menu_items"
  FOR EACH ROW EXECUTE FUNCTION menu_items_slug_free();

CREATE OR REPLACE FUNCTION menu_item_old_slugs_free() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('menu:names', 0));
  IF EXISTS (SELECT 1 FROM menu_items m WHERE m.slug = NEW.slug) THEN
    RAISE EXCEPTION 'the address % is a dish''s address now', NEW.slug
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'menu_items_slug_key';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER menu_item_old_slugs_free BEFORE INSERT OR UPDATE ON "menu_item_old_slugs"
  FOR EACH ROW EXECUTE FUNCTION menu_item_old_slugs_free();

-- ---------------------------------------------------------------- what may change a dish (H7.3)

-- Dish content changes only through the definer functions below (they run as the owner). The
-- kitchen and admins may mark a dish that has been on the menu sold out or back on; nobody else
-- writes the table. Generated columns read as null here, so they are left out of the comparison.
CREATE OR REPLACE FUNCTION menu_items_guard_write() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public
  AS $$
DECLARE
  actor text := app_role();
  free constant text[] := ARRAY['is_available', 'sold_out_at', 'sold_out_by', 'updated_at', 'search_vector',
    'on_menu'];
BEGIN
  IF actor = 'system'
    OR pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'MEMBER') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT app_is_demo() AND actor IN ('kitchen', 'admin') AND OLD.published_at IS NOT NULL
    AND (to_jsonb(NEW) - free) IS NOT DISTINCT FROM (to_jsonb(OLD) - free) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'permission denied: % may not change the menu', actor
    USING ERRCODE = 'insufficient_privilege';
END
$$;

-- ---------------------------------------------------------------- the kitchen's switch in History (§10)

-- Every switch is recorded, whatever path made it. The writer names its path in
-- foodz.availability_from (board, menu-admin, refusal); only the menu admin's gets an Undo.
CREATE OR REPLACE FUNCTION menu_items_note_availability() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  src text := coalesce(nullif(current_setting('foodz.availability_from', true), ''), 'board');
  secs integer := nullif(current_setting('foodz.undo_seconds', true), '')::integer;
BEGIN
  -- An Undo from the menu admin writes its own `undone` row instead.
  IF current_setting('foodz.availability_undoing', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.is_available IS DISTINCT FROM OLD.is_available THEN
    PERFORM app_dish_event(NEW.id, CASE WHEN NEW.is_available THEN 'back-on' ELSE 'sold-out' END, NEW.version,
      jsonb_build_object('soldOutAt', app_iso(coalesce(NEW.sold_out_at, OLD.sold_out_at)),
        'soldOutBy', coalesce(NEW.sold_out_by, OLD.sold_out_by)),
      CASE WHEN src = 'menu-admin' THEN app_dish_undo_until(secs) END, NULL, NULL, NULL, src);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER menu_items_note_availability AFTER UPDATE OF is_available ON "menu_items"
  FOR EACH ROW EXECUTE FUNCTION menu_items_note_availability();

-- ---------------------------------------------------------------- app_save_dish (§4.2)

-- `p`: { dishId?, newId, expectedVersion?, key, mode: draft | put-on | save, title, slug,
-- description, cuisine, priceCents?, prepMinutes, flavors[], tags[], isSpecial,
-- photos[{ kind: keep | new | restore, id, url?, alt, decorative, credit? }], undoSeconds }.
-- Problems come back as { field, code, why?, holderId? }; the service words them.
CREATE OR REPLACE FUNCTION app_save_dish(p jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  key uuid := nullif(p ->> 'key', '')::uuid;
  k uuid := nullif(p ->> 'key', '')::uuid;
  creating boolean := nullif(p ->> 'dishId', '') IS NULL;
  this_id uuid := coalesce(nullif(p ->> 'dishId', ''), nullif(p ->> 'newId', ''))::uuid;
  mode text := p ->> 'mode';
  new_title text := p ->> 'title';
  new_slug text := p ->> 'slug';
  new_description text := p ->> 'description';
  new_cuisine "Cuisine" := (p ->> 'cuisine')::"Cuisine";
  new_price integer := nullif(p ->> 'priceCents', '')::integer;
  new_prep integer := coalesce(nullif(p ->> 'prepMinutes', '')::integer, 20);
  new_flavors text[] := ARRAY(SELECT f.x FROM jsonb_array_elements_text(coalesce(p -> 'flavors', '[]'))
    WITH ORDINALITY AS f(x, n) ORDER BY f.n);
  new_tags "DishTag"[] := ARRAY(SELECT DISTINCT t FROM (
    SELECT x::"DishTag" AS t FROM jsonb_array_elements_text(coalesce(p -> 'tags', '[]')) x
    UNION SELECT 'VEGETARIAN'::"DishTag" WHERE coalesce(p -> 'tags', '[]') ? 'VEGAN') s ORDER BY t);
  new_special boolean := coalesce((p ->> 'isSpecial')::boolean, false);
  photos jsonb := coalesce(p -> 'photos', '[]');
  undo timestamp(3) := app_dish_undo_until(nullif(p ->> 'undoSeconds', '')::integer);
  prev menu_items%ROWTYPE;
  d menu_items%ROWTYPE;
  st text := 'new';
  goes_on boolean;
  problems jsonb := '[]';
  holder uuid;
  keyed menu_item_events%ROWTYPE;
  ph jsonb;
  n integer;
  pid uuid;
  pr menu_item_photos%ROWTYPE;
  up uploads%ROWTYPE;
  made "PhotoMadeAs";
  cr jsonb;
  seen uuid[] := '{}';
  c_source "PhotoCreditSource";
  c_license "PhotoLicense";
  c_alt text;
  c_decorative boolean;
  new_photo uuid;
  added jsonb := '[]';
  removed jsonb := '[]';
  restored jsonb := '[]';
  before_photos jsonb := '[]';
  before_cover uuid;
  after_cover uuid;
  changes jsonb := '{}';
  events jsonb := '[]';
  ev uuid;
  undo_event uuid;
  undo_at timestamp(3);
  first_on boolean;
  failed text;
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  IF key IS NULL OR this_id IS NULL OR mode IS NULL THEN
    RAISE EXCEPTION 'app_save_dish needs a key, an id and a mode' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- One press at a time per key: a double press waits, then answers the first result. A key is
  -- one person's, for one dish (a new one, or the dish named): any other use is refused.
  PERFORM pg_advisory_xact_lock(hashtextextended('dish-key:' || key::text, 0));
  SELECT * INTO keyed FROM menu_item_events WHERE idempotency_key = key;
  IF FOUND THEN
    IF keyed.actor_id IS DISTINCT FROM app_user_id()
      OR (creating AND keyed.kind <> 'created') OR (NOT creating AND keyed.menu_item_id <> this_id) THEN
      RETURN jsonb_build_object('outcome', 'key-used');
    END IF;
    RETURN jsonb_build_object('outcome', 'replayed') || coalesce(app_dish_brief(keyed.menu_item_id), '{}');
  END IF;

  IF NOT creating THEN
    SELECT * INTO prev FROM menu_items WHERE id = this_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'not-found');
    END IF;
  END IF;
  -- Lock order everywhere: names, specials, size, the dish row, then the tab's order row.
  IF creating OR new_title IS DISTINCT FROM prev.title OR new_slug IS DISTINCT FROM prev.slug THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('menu:names', 0));
  END IF;
  IF new_special THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('menu:specials', 0));
  END IF;
  IF creating OR mode = 'put-on' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('menu:size', 0));
  END IF;

  IF creating THEN
    IF mode NOT IN ('draft', 'put-on') THEN
      RETURN jsonb_build_object('outcome', 'state', 'state', 'new', 'mode', mode);
    END IF;
    IF (SELECT count(*) FROM menu_items) >= 300 THEN
      RETURN jsonb_build_object('outcome', 'menu-full', 'limit', 'all');
    END IF;
  ELSE
    SELECT * INTO prev FROM menu_items WHERE id = this_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'not-found');
    END IF;
    st := app_dish_state_of(prev);
    IF (st = 'draft' AND mode NOT IN ('draft', 'put-on')) OR (st IN ('on', 'hidden') AND mode <> 'save') THEN
      RETURN jsonb_build_object('outcome', 'state', 'state', st, 'mode', mode, 'latest', app_dish_latest(this_id));
    END IF;
    IF nullif(p ->> 'expectedVersion', '')::integer IS DISTINCT FROM prev.version THEN
      RETURN jsonb_build_object('outcome', 'stale', 'latest', app_dish_latest(this_id));
    END IF;
    -- A dish that has been on the menu changes price only through Change price (§2.4).
    IF prev.published_at IS NOT NULL AND new_price IS NOT NULL THEN
      RETURN jsonb_build_object('outcome',
        CASE WHEN app_role() = 'admin' THEN 'field-not-allowed' ELSE 'price-not-allowed' END);
    END IF;
  END IF;
  IF mode = 'put-on' AND (SELECT count(*) FROM menu_items WHERE on_menu) >= 100 THEN
    RETURN jsonb_build_object('outcome', 'menu-full', 'limit', 'menu');
  END IF;
  goes_on := mode = 'put-on' OR st = 'on';

  -- §2: every rule together. First what the service cleans and counts (security S4): lengths in
  -- characters, and no control or direction characters in what a person typed. A dish keeps
  -- text it already had.
  IF creating OR new_title IS DISTINCT FROM prev.title THEN
    IF char_length(btrim(coalesce(new_title, ''))) NOT BETWEEN 2 AND 50 THEN
      problems := problems || jsonb_build_object('field', 'title', 'code', 'FIELD_NOT_ALLOWED', 'why', 'length');
    ELSIF NOT app_plain_text_ok(new_title) THEN
      problems := problems || jsonb_build_object('field', 'title', 'code', 'FIELD_NOT_ALLOWED', 'why', 'characters');
    END IF;
  END IF;
  IF creating OR new_description IS DISTINCT FROM prev.description THEN
    IF char_length(btrim(coalesce(new_description, ''))) NOT BETWEEN 20 AND 500 THEN
      problems := problems || jsonb_build_object('field', 'description', 'code', 'FIELD_NOT_ALLOWED', 'why', 'length');
    ELSIF NOT app_plain_text_ok(new_description) THEN
      problems := problems || jsonb_build_object('field', 'description', 'code', 'FIELD_NOT_ALLOWED',
        'why', 'characters');
    END IF;
  END IF;
  problems := problems || coalesce((
    SELECT jsonb_agg(jsonb_build_object('field', 'flavors.' || (f.n - 1), 'code', 'FIELD_NOT_ALLOWED',
      'why', CASE WHEN char_length(f.x) NOT BETWEEN 2 AND 40 THEN 'length' ELSE 'characters' END) ORDER BY f.n)
    FROM unnest(new_flavors) WITH ORDINALITY AS f(x, n)
    WHERE NOT (f.x = ANY (coalesce(prev.flavors, '{}')))
      AND (char_length(f.x) NOT BETWEEN 2 AND 40 OR NOT app_plain_text_ok(f.x))), '[]');
  SELECT id INTO holder FROM menu_items
  WHERE lower(foodz_unaccent(title)) = lower(foodz_unaccent(new_title)) AND id <> this_id LIMIT 1;
  IF FOUND THEN
    problems := problems || jsonb_build_object('field', 'title', 'code', 'NAME_TAKEN', 'holderId', holder);
  END IF;
  IF creating OR new_slug IS DISTINCT FROM prev.slug THEN
    IF NOT app_dish_address_ok(new_slug) THEN
      problems := problems || jsonb_build_object('field', 'slug', 'code', 'SLUG_INVALID');
    ELSE
      SELECT id INTO holder FROM menu_items WHERE slug = new_slug AND id <> this_id;
      IF FOUND THEN
        problems := problems || jsonb_build_object('field', 'slug', 'code', 'SLUG_TAKEN', 'holderId', holder);
      ELSE
        SELECT menu_item_id INTO holder FROM menu_item_old_slugs WHERE slug = new_slug AND menu_item_id <> this_id;
        IF FOUND THEN
          problems := problems || jsonb_build_object('field', 'slug', 'code', 'SLUG_WAS_USED', 'holderId', holder);
        END IF;
      END IF;
    END IF;
  END IF;
  IF (creating OR prev.published_at IS NULL) AND (new_price IS NULL OR new_price NOT BETWEEN 50 AND 20000) THEN
    problems := problems || jsonb_build_object('field', 'priceCents', 'code', 'PRICE_OUT_OF_RANGE');
  END IF;
  IF cardinality(new_flavors) > 8 THEN
    problems := problems || jsonb_build_object('field', 'flavors', 'code', 'TOO_MANY_FLAVORS');
  END IF;
  problems := problems || coalesce((
    SELECT jsonb_agg(jsonb_build_object('field', 'flavors.' || (f.n - 1), 'code', 'FLAVOR_DUPLICATE') ORDER BY f.n)
    FROM unnest(new_flavors) WITH ORDINALITY AS f(x, n)
    WHERE EXISTS (SELECT 1 FROM unnest(new_flavors) WITH ORDINALITY AS g(y, m)
      WHERE g.m < f.n AND lower(foodz_unaccent(g.y)) = lower(foodz_unaccent(f.x)))), '[]');
  IF new_special AND goes_on AND NOT (st = 'on' AND prev.is_special)
    AND (SELECT count(*) FROM menu_items WHERE on_menu AND is_special AND id <> this_id) >= 6 THEN
    problems := problems || jsonb_build_object('field', 'isSpecial', 'code', 'TOO_MANY_SPECIALS');
  END IF;

  IF jsonb_array_length(photos) > 6 THEN
    problems := problems || jsonb_build_object('field', 'photos', 'code', 'TOO_MANY_PHOTOS');
  END IF;
  FOR ph, n IN SELECT value, ordinality FROM jsonb_array_elements(photos) WITH ORDINALITY LOOP
    pid := nullif(ph ->> 'id', '')::uuid;
    made := NULL;
    IF pid IS NULL OR pid = ANY (seen) THEN
      problems := problems || jsonb_build_object('field', 'photos.' || (n - 1), 'code', 'PHOTO_NOT_USABLE');
      CONTINUE;
    END IF;
    seen := seen || pid;
    IF ph ->> 'kind' = 'new' THEN
      SELECT * INTO up FROM uploads WHERE id = pid;
      IF NOT FOUND OR up.owner_id IS DISTINCT FROM app_user_id() OR up.purpose <> 'MENU_IMAGE'
        OR up.bucket <> 'PUBLIC' OR up.created_at <= now_ - interval '24 hours'
        OR EXISTS (SELECT 1 FROM menu_item_photos x WHERE x.upload_id = pid) THEN
        problems := problems || jsonb_build_object('field', 'photos.' || (n - 1), 'code', 'PHOTO_NOT_USABLE');
        CONTINUE;
      END IF;
      IF up.status = 'PENDING' THEN
        problems := problems || jsonb_build_object('field', 'photos.' || (n - 1), 'code', 'PHOTO_NOT_READY');
        CONTINUE;
      END IF;
      IF up.status <> 'READY' OR up.shape IS NULL OR NOT app_photo_url_ok(ph ->> 'url')
        OR NOT app_upload_url_ok(ph ->> 'url', up.key) THEN
        problems := problems || jsonb_build_object('field', 'photos.' || (n - 1), 'code', 'PHOTO_NOT_USABLE');
        CONTINUE;
      END IF;
      made := CASE WHEN up.shape = 'circle' THEN 'CIRCLE' ELSE 'CUTOUT' END;
    ELSIF ph ->> 'kind' IN ('keep', 'restore') AND NOT creating THEN
      SELECT * INTO pr FROM menu_item_photos WHERE id = pid AND menu_item_id = this_id;
      IF NOT FOUND
        OR (ph ->> 'kind' = 'keep' AND pr.removed_at IS NOT NULL)
        OR (ph ->> 'kind' = 'restore' AND (pr.removed_at IS NULL OR pr.removed_at <= now_ - interval '30 days'
          OR pr.file_deleted_at IS NOT NULL)) THEN
        problems := problems || jsonb_build_object('field', 'photos.' || (n - 1), 'code', 'PHOTO_NOT_USABLE');
        CONTINUE;
      END IF;
      made := pr.made_as;
    ELSE
      problems := problems || jsonb_build_object('field', 'photos.' || (n - 1), 'code', 'PHOTO_NOT_USABLE');
      CONTINUE;
    END IF;

    -- The cover is decorative or described; photos 2 to 6 are described, seeded ones excepted.
    IF n = 1 AND NOT coalesce((ph ->> 'decorative')::boolean, false) AND nullif(ph ->> 'alt', '') IS NULL THEN
      problems := problems || jsonb_build_object('field', 'photos.0.alt', 'code', 'PHOTO_DESCRIPTION_REQUIRED');
    ELSIF n > 1 AND made <> 'SEEDED' AND nullif(ph ->> 'alt', '') IS NULL THEN
      problems := problems || jsonb_build_object('field', 'photos.' || (n - 1) || '.alt',
        'code', 'PHOTO_DESCRIPTION_REQUIRED');
    END IF;
    IF char_length(ph ->> 'alt') > 150 THEN
      problems := problems || jsonb_build_object('field', 'photos.' || (n - 1) || '.alt', 'code', 'PHOTO_NOT_USABLE');
    ELSIF NOT app_plain_text_ok(ph ->> 'alt') THEN
      problems := problems || jsonb_build_object('field', 'photos.' || (n - 1) || '.alt', 'code', 'FIELD_NOT_ALLOWED',
        'why', 'characters');
    END IF;

    cr := CASE WHEN jsonb_typeof(ph -> 'credit') = 'object' THEN ph -> 'credit' END;
    IF made = 'SEEDED' THEN
      -- Its credit, if any, came with the seed and stays as it is.
      IF cr IS NOT NULL THEN
        problems := problems || jsonb_build_object('field', 'photos.' || (n - 1) || '.credit',
          'code', 'FIELD_NOT_ALLOWED', 'why', CASE WHEN pr.credit_source IS NULL THEN 'seeded' ELSE 'seeded-credited' END);
      END IF;
    ELSIF cr IS NULL THEN
      IF goes_on THEN
        problems := problems || jsonb_build_object('field', 'photos.' || (n - 1) || '.credit',
          'code', 'PHOTO_CREDIT_REQUIRED', 'why', 'missing');
      END IF;
    ELSE
      problems := problems || app_credit_problems(cr, 'photos.' || (n - 1) || '.credit');
    END IF;
  END LOOP;

  IF jsonb_array_length(problems) > 0 THEN
    RETURN jsonb_build_object('outcome', 'invalid', 'problems', problems);
  END IF;

  -- The writes.
  IF NOT creating THEN
    before_photos := app_dish_photo_list(this_id);
    SELECT id INTO before_cover FROM menu_item_photos
    WHERE menu_item_id = this_id AND removed_at IS NULL ORDER BY "position" LIMIT 1;
  END IF;
  BEGIN
    IF creating THEN
      INSERT INTO menu_items (id, slug, title, description, price_cents, cuisine, images, flavors, prep_minutes,
        is_special, tags, version, "position", created_by, updated_by, edited_at, created_at, updated_at)
      VALUES (this_id, new_slug, new_title, new_description, new_price, new_cuisine, '{}', new_flavors, new_prep,
        new_special, new_tags, 1, 0, app_user_id(), app_user_id(), now_, now_, now_)
      RETURNING * INTO d;
    ELSE
      UPDATE menu_items SET title = new_title, slug = new_slug, description = new_description,
        price_cents = coalesce(new_price, price_cents), cuisine = new_cuisine, flavors = new_flavors,
        prep_minutes = new_prep, is_special = new_special, tags = new_tags
      WHERE id = this_id
      RETURNING * INTO d;
      IF prev.published_at IS NOT NULL AND d.slug <> prev.slug THEN
        INSERT INTO menu_item_old_slugs (slug, menu_item_id, replaced_at, replaced_by)
        VALUES (prev.slug, this_id, now_, app_user_id());
      END IF;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    -- Someone outside these functions took the name or address a moment ago.
    GET STACKED DIAGNOSTICS failed = CONSTRAINT_NAME;
    RETURN jsonb_build_object('outcome', 'invalid', 'race', true, 'problems', jsonb_build_array(
      CASE WHEN failed = 'menu_items_title_key' THEN jsonb_build_object('field', 'title', 'code', 'NAME_TAKEN',
          'race', true, 'holderId', (SELECT id FROM menu_items
            WHERE lower(foodz_unaccent(title)) = lower(foodz_unaccent(new_title)) AND id <> this_id LIMIT 1))
        WHEN failed = 'menu_item_old_slugs_pkey' THEN jsonb_build_object('field', 'slug', 'code', 'SLUG_WAS_USED',
          'race', true)
        ELSE jsonb_build_object('field', 'slug', 'code', 'SLUG_TAKEN', 'race', true,
          'holderId', (SELECT id FROM menu_items WHERE slug = new_slug AND id <> this_id)) END));
  END;

  -- Photos: live ones left out are removed (kept 30 days), then the list is written in order.
  IF NOT creating THEN
    FOR pr IN SELECT * FROM menu_item_photos
      WHERE menu_item_id = this_id AND removed_at IS NULL AND NOT (id = ANY (seen)) ORDER BY "position" LOOP
      UPDATE menu_item_photos SET "position" = NULL, removed_at = now_, removed_by = app_user_id() WHERE id = pr.id;
      removed := removed || jsonb_build_object('photoId', pr.id, 'position', pr."position");
    END LOOP;
  END IF;
  FOR ph, n IN SELECT value, ordinality FROM jsonb_array_elements(photos) WITH ORDINALITY LOOP
    pid := (ph ->> 'id')::uuid;
    c_decorative := n = 1 AND coalesce((ph ->> 'decorative')::boolean, false);
    c_alt := CASE WHEN c_decorative THEN NULL ELSE nullif(ph ->> 'alt', '') END;
    cr := CASE WHEN jsonb_typeof(ph -> 'credit') = 'object' THEN ph -> 'credit' END;
    c_source := (cr ->> 'source')::"PhotoCreditSource";
    c_license := CASE c_source WHEN 'OWN' THEN NULL WHEN 'UNSPLASH' THEN 'UNSPLASH' WHEN 'PEXELS' THEN 'PEXELS'
      ELSE nullif(cr ->> 'license', '')::"PhotoLicense" END;
    IF ph ->> 'kind' = 'new' THEN
      SELECT * INTO up FROM uploads WHERE id = pid;
      INSERT INTO menu_item_photos (menu_item_id, "position", url, upload_id, made_as, alt, decorative,
        credit_source, credit_author, credit_author_url, credit_original_url, credit_title, credit_license,
        added_by, added_at)
      VALUES (this_id, n, ph ->> 'url', pid, CASE WHEN up.shape = 'circle' THEN 'CIRCLE'::"PhotoMadeAs"
          ELSE 'CUTOUT'::"PhotoMadeAs" END, c_alt, c_decorative,
        c_source, CASE WHEN c_source = 'OWN' THEN 'Foodz' ELSE nullif(btrim(cr ->> 'author'), '') END,
        CASE WHEN c_source = 'OWN' THEN NULL ELSE nullif(cr ->> 'authorUrl', '') END,
        CASE WHEN c_source = 'OWN' THEN NULL ELSE nullif(cr ->> 'originalUrl', '') END,
        CASE WHEN c_source = 'OWN' THEN NULL ELSE nullif(btrim(cr ->> 'title'), '') END,
        c_license, app_user_id(), now_)
      RETURNING id INTO new_photo;
      added := added || jsonb_build_object('photoId', new_photo, 'position', n, 'uploadId', pid);
    ELSE
      SELECT * INTO pr FROM menu_item_photos WHERE id = pid;
      -- A seeded photo keeps the credit it came with (none can be sent for it).
      UPDATE menu_item_photos x SET "position" = n, alt = c_alt, decorative = c_decorative,
        credit_source = CASE WHEN x.made_as = 'SEEDED' THEN x.credit_source ELSE c_source END,
        credit_author = CASE WHEN x.made_as = 'SEEDED' THEN x.credit_author
          WHEN c_source = 'OWN' THEN 'Foodz' ELSE nullif(btrim(cr ->> 'author'), '') END,
        credit_author_url = CASE WHEN x.made_as = 'SEEDED' THEN x.credit_author_url
          WHEN c_source = 'OWN' THEN NULL ELSE nullif(cr ->> 'authorUrl', '') END,
        credit_original_url = CASE WHEN x.made_as = 'SEEDED' THEN x.credit_original_url
          WHEN c_source = 'OWN' THEN NULL ELSE nullif(cr ->> 'originalUrl', '') END,
        credit_title = CASE WHEN x.made_as = 'SEEDED' THEN x.credit_title
          WHEN c_source = 'OWN' THEN NULL ELSE nullif(btrim(cr ->> 'title'), '') END,
        credit_license = CASE WHEN x.made_as = 'SEEDED' THEN x.credit_license ELSE c_license END,
        removed_at = NULL, removed_by = NULL
      WHERE x.id = pid;
      IF pr.removed_at IS NOT NULL THEN
        restored := restored || jsonb_build_object('photoId', pid, 'position', n);
      END IF;
    END IF;
  END LOOP;
  PERFORM app_dish_sync_images(this_id);
  SELECT id INTO after_cover FROM menu_item_photos
  WHERE menu_item_id = this_id AND removed_at IS NULL ORDER BY "position" LIMIT 1;

  IF NOT creating THEN
    changes := app_dish_changes(prev, d);
    IF before_photos IS DISTINCT FROM app_dish_photo_list(this_id) THEN
      changes := changes || jsonb_build_object('photos', jsonb_build_array(before_photos, app_dish_photo_list(this_id)));
    END IF;
  END IF;
  IF creating OR changes <> '{}' THEN
    UPDATE menu_items SET version = CASE WHEN creating THEN 1 ELSE version + 1 END, updated_by = app_user_id(),
      edited_at = now_, updated_at = now_
    WHERE id = this_id
    RETURNING * INTO d;
  ELSE
    SELECT * INTO d FROM menu_items WHERE id = this_id;
  END IF;

  -- A dish on the menu that changes category goes to the end of its new tab (A125.2, A135.4).
  IF st = 'on' AND d.cuisine <> prev.cuisine THEN
    PERFORM 1 FROM menu_orders WHERE cuisine IN (prev.cuisine, d.cuisine) ORDER BY cuisine FOR UPDATE;
    UPDATE menu_items SET "position" = app_dish_end_position(d.cuisine, this_id) WHERE id = this_id
    RETURNING * INTO d;
    UPDATE menu_orders SET version = version + 1, updated_by = app_user_id(), updated_at = now_
    WHERE cuisine IN (prev.cuisine, d.cuisine);
  END IF;

  -- History: the first row a press writes carries its key.
  IF creating THEN
    ev := app_dish_event(this_id, 'created', d.version, '{}', NULL, NULL, k);
    k := NULL;
    events := events || jsonb_build_object('id', ev, 'kind', 'created');
  ELSIF changes <> '{}' THEN
    ev := app_dish_event(this_id, 'saved', d.version, changes, NULL, NULL, k);
    k := NULL;
    events := events || jsonb_build_object('id', ev, 'kind', 'saved',
      'fields', (SELECT jsonb_agg(f ORDER BY f) FROM jsonb_object_keys(changes) f));
  END IF;
  IF NOT creating AND prev.published_at IS NOT NULL AND d.slug <> prev.slug THEN
    ev := app_dish_event(this_id, 'address-changed', d.version, jsonb_build_object('from', prev.slug, 'to', d.slug),
      NULL, NULL, k);
    k := NULL;
    events := events || jsonb_build_object('id', ev, 'kind', 'address-changed', 'from', prev.slug, 'to', d.slug);
  END IF;
  FOR ph IN SELECT value FROM jsonb_array_elements(added) LOOP
    ev := app_dish_event(this_id, 'photo-added', d.version, ph, NULL, NULL, k);
    k := NULL;
    events := events || (ph || jsonb_build_object('id', ev, 'kind', 'photo-added'));
  END LOOP;
  FOR ph IN SELECT value FROM jsonb_array_elements(removed) LOOP
    ev := app_dish_event(this_id, 'photo-removed', d.version, ph, undo, NULL, k);
    k := NULL;
    undo_event := coalesce(undo_event, ev);
    undo_at := undo;
    events := events || (ph || jsonb_build_object('id', ev, 'kind', 'photo-removed'));
  END LOOP;
  FOR ph IN SELECT value FROM jsonb_array_elements(restored) LOOP
    ev := app_dish_event(this_id, 'photo-restored', d.version, ph, NULL, NULL, k);
    k := NULL;
    events := events || (ph || jsonb_build_object('id', ev, 'kind', 'photo-restored'));
  END LOOP;
  IF NOT creating AND after_cover IS NOT NULL AND before_cover IS DISTINCT FROM after_cover THEN
    ev := app_dish_event(this_id, 'photo-cover', d.version,
      jsonb_build_object('photoId', after_cover, 'from', before_cover), NULL, NULL, k);
    k := NULL;
    events := events || jsonb_build_object('id', ev, 'kind', 'photo-cover', 'photoId', after_cover);
  END IF;

  -- "Save and put on the menu": §4.5's put on in the same transaction.
  IF mode = 'put-on' THEN
    PERFORM 1 FROM menu_orders WHERE cuisine = d.cuisine FOR UPDATE;
    first_on := d.published_at IS NULL;
    UPDATE menu_items SET published_at = coalesce(published_at, now_), on_menu_since = now_,
      "position" = app_dish_end_position(d.cuisine, this_id), edited_at = now_, updated_by = app_user_id(),
      updated_at = now_
    WHERE id = this_id
    RETURNING * INTO d;
    UPDATE menu_orders SET version = version + 1, updated_by = app_user_id(), updated_at = now_
    WHERE cuisine = d.cuisine;
    ev := app_dish_event(this_id, 'put-on', d.version, jsonb_build_object('first', first_on), undo, NULL, k);
    k := NULL;
    undo_event := ev;
    undo_at := undo;
    events := events || jsonb_build_object('id', ev, 'kind', 'put-on', 'first', first_on);
  END IF;

  RETURN jsonb_build_object('outcome', 'done', 'dishId', this_id, 'version', d.version,
    'state', app_dish_state_of(d), 'was', st, 'slug', d.slug, 'title', d.title, 'cuisine', d.cuisine,
    'onMenu', d.on_menu, 'created', creating, 'unchanged', jsonb_array_length(events) = 0,
    'events', events, 'undoEventId', undo_event, 'undoUntil', app_iso(undo_at));
END
$$;

-- ---------------------------------------------------------------- app_duplicate_dish (§4.3)

-- `titles` and `slugs` are the candidates in order ("Copy of Kimchi", "Copy of Kimchi 2", …),
-- cut to fit by the service; the first free one of each is taken under the names lock.
CREATE OR REPLACE FUNCTION app_duplicate_dish(source uuid, new_id uuid, key uuid, titles text[], slugs text[])
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  s menu_items%ROWTYPE;
  d menu_items%ROWTYPE;
  holder uuid;
  pick_title text;
  pick_slug text;
  ev uuid;
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  IF key IS NULL OR new_id IS NULL THEN
    RAISE EXCEPTION 'app_duplicate_dish needs a key and an id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('dish-key:' || key::text, 0));
  SELECT menu_item_id INTO holder FROM menu_item_events
  WHERE idempotency_key = key AND actor_id = app_user_id() AND kind = 'duplicated'
    AND changes ->> 'fromId' = app_duplicate_dish.source::text;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'created', true) || coalesce(app_dish_brief(holder), '{}');
  END IF;
  IF EXISTS (SELECT 1 FROM menu_item_events WHERE idempotency_key = key) THEN
    RETURN jsonb_build_object('outcome', 'key-used');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('menu:names', 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('menu:size', 0));
  SELECT * INTO s FROM menu_items WHERE id = source;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF (SELECT count(*) FROM menu_items) >= 300 THEN
    RETURN jsonb_build_object('outcome', 'menu-full', 'limit', 'all');
  END IF;
  SELECT u.t INTO pick_title FROM unnest(titles) WITH ORDINALITY AS u(t, n)
  WHERE char_length(u.t) BETWEEN 2 AND 50
    AND NOT EXISTS (SELECT 1 FROM menu_items m WHERE lower(foodz_unaccent(m.title)) = lower(foodz_unaccent(u.t)))
  ORDER BY u.n LIMIT 1;
  SELECT u.x INTO pick_slug FROM unnest(slugs) WITH ORDINALITY AS u(x, n)
  WHERE app_dish_address_ok(u.x)
    AND NOT EXISTS (SELECT 1 FROM menu_items m WHERE m.slug = u.x)
    AND NOT EXISTS (SELECT 1 FROM menu_item_old_slugs o WHERE o.slug = u.x)
  ORDER BY u.n LIMIT 1;
  IF pick_title IS NULL OR pick_slug IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid', 'problems', jsonb_build_array(
      CASE WHEN pick_title IS NULL THEN jsonb_build_object('field', 'title', 'code', 'NAME_TAKEN')
        ELSE jsonb_build_object('field', 'slug', 'code', 'SLUG_TAKEN') END));
  END IF;

  INSERT INTO menu_items (id, slug, title, description, price_cents, cuisine, images, flavors, prep_minutes,
    is_special, tags, version, "position", created_by, updated_by, edited_at, created_at, updated_at)
  VALUES (new_id, pick_slug, pick_title, s.description, s.price_cents, s.cuisine, '{}', s.flavors, s.prep_minutes,
    s.is_special, s.tags, 1, 0, app_user_id(), app_user_id(), now_, now_, now_)
  RETURNING * INTO d;
  -- The copy's photos point at the same files; nothing is copied.
  INSERT INTO menu_item_photos (menu_item_id, "position", url, upload_id, made_as, alt, decorative, credit_source,
    credit_author, credit_author_url, credit_original_url, credit_title, credit_license, added_by, added_at)
  SELECT new_id, p."position", p.url, p.upload_id, p.made_as, p.alt, p.decorative, p.credit_source, p.credit_author,
    p.credit_author_url, p.credit_original_url, p.credit_title, p.credit_license, app_user_id(), now_
  FROM menu_item_photos p WHERE p.menu_item_id = source AND p.removed_at IS NULL;
  PERFORM app_dish_sync_images(new_id);
  ev := app_dish_event(new_id, 'duplicated', 1, jsonb_build_object('fromId', source, 'fromTitle', s.title),
    NULL, NULL, key);
  RETURN jsonb_build_object('outcome', 'done', 'dishId', new_id, 'version', 1, 'state', 'draft', 'was', 'new',
    'slug', pick_slug, 'title', pick_title, 'cuisine', d.cuisine, 'onMenu', false, 'created', true,
    'unchanged', false, 'events', jsonb_build_array(jsonb_build_object('id', ev, 'kind', 'duplicated')),
    'undoEventId', NULL, 'undoUntil', NULL);
END
$$;

-- ---------------------------------------------------------------- app_change_dish_price (§4.4)

CREATE OR REPLACE FUNCTION app_change_dish_price(target uuid, expected integer, cents integer, step_up text,
  key uuid, undo_seconds integer DEFAULT 10) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  undo timestamp(3) := app_dish_undo_until(undo_seconds);
  d menu_items%ROWTYPE;
  e menu_item_events%ROWTYPE;
  was integer;
  step text := CASE WHEN step_up IN ('entered', 'window') THEN step_up END;
  made uuid;
BEGIN
  IF app_role() = 'content_editor' THEN
    RETURN jsonb_build_object('outcome', 'price-not-allowed');
  END IF;
  IF app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  IF key IS NULL THEN
    RAISE EXCEPTION 'app_change_dish_price needs a key' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('dish-key:' || key::text, 0));
  SELECT * INTO e FROM menu_item_events WHERE idempotency_key = key;
  IF FOUND THEN
    IF e.actor_id IS DISTINCT FROM app_user_id() OR e.menu_item_id <> target OR e.kind <> 'price-changed' THEN
      RETURN jsonb_build_object('outcome', 'key-used');
    END IF;
    RETURN coalesce(app_dish_brief(e.menu_item_id) - 'priceCents', '{}') || jsonb_build_object('outcome', 'replayed',
      'dishId', e.menu_item_id, 'eventId', e.id, 'priceCents', (e.changes ->> 'to')::integer,
      'fromPriceCents', (e.changes ->> 'from')::integer, 'undoUntil', app_iso(e.undo_until));
  END IF;
  SELECT * INTO d FROM menu_items WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF d.published_at IS NULL THEN
    RETURN jsonb_build_object('outcome', 'state', 'state', 'draft');
  END IF;
  IF d.price_cents IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('outcome', 'changed', 'latest', app_dish_latest(target));
  END IF;
  IF cents IS NULL OR cents NOT BETWEEN 50 AND 20000 THEN
    RETURN jsonb_build_object('outcome', 'invalid', 'problems', jsonb_build_array(
      jsonb_build_object('field', 'priceCents', 'code', 'PRICE_OUT_OF_RANGE')));
  END IF;
  IF cents = d.price_cents THEN
    RETURN jsonb_build_object('outcome', 'invalid', 'problems', jsonb_build_array(
      jsonb_build_object('field', 'priceCents', 'code', 'PRICE_OUT_OF_RANGE', 'why', 'same')));
  END IF;
  -- A cut asks for a code first (A126.5); a rise never does.
  IF cents < d.price_cents AND step IS NULL THEN
    RETURN jsonb_build_object('outcome', 'step-up');
  END IF;
  was := d.price_cents;
  UPDATE menu_items SET price_cents = cents, edited_at = app_now(), updated_by = app_user_id(), updated_at = app_now()
  WHERE id = target
  RETURNING * INTO d;
  made := app_dish_event(target, 'price-changed', d.version, jsonb_build_object('from', was, 'to', cents), undo,
    NULL, key, CASE WHEN cents < was THEN step END);
  RETURN jsonb_build_object('outcome', 'done', 'dishId', target, 'eventId', made, 'undoUntil', app_iso(undo),
    'priceCents', cents, 'fromPriceCents', was, 'state', app_dish_state_of(d), 'onMenu', d.on_menu,
    'title', d.title, 'slug', d.slug, 'cuisine', d.cuisine, 'version', d.version);
END
$$;

-- ---------------------------------------------------------------- app_dish_state (§4.5)

-- `action`: put-on | hide | put-back. `p`: hide's { reason, kitchenCanMake, expectedUnpaidOrderIds },
-- put back's { keepSoldOut, todayOpensAt }.
CREATE OR REPLACE FUNCTION app_dish_state(target uuid, action text, p jsonb, key uuid,
  undo_seconds integer DEFAULT 10) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  undo timestamp(3) := app_dish_undo_until(undo_seconds);
  d menu_items%ROWTYPE;
  e menu_item_events%ROWTYPE;
  mo menu_orders%ROWTYPE;
  st text;
  missing jsonb;
  unpaid jsonb := '[]';
  can_make boolean := (p ->> 'kitchenCanMake')::boolean;
  reason text := nullif(btrim(p ->> 'reason'), '');
  keep_sold_out boolean := coalesce((p ->> 'keepSoldOut')::boolean, false);
  opens timestamp(3) := app_utc(p ->> 'todayOpensAt');
  first_on boolean;
  made uuid;
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor') OR action IS NULL
    OR action NOT IN ('put-on', 'hide', 'put-back') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  IF key IS NULL THEN
    RAISE EXCEPTION 'app_dish_state needs a key' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('dish-key:' || key::text, 0));
  SELECT * INTO e FROM menu_item_events WHERE idempotency_key = key;
  IF FOUND THEN
    IF e.actor_id IS DISTINCT FROM app_user_id() OR e.menu_item_id <> target
      OR e.kind <> (CASE action WHEN 'hide' THEN 'hidden' ELSE action END) THEN
      RETURN jsonb_build_object('outcome', 'key-used');
    END IF;
    RETURN coalesce(app_dish_brief(e.menu_item_id), '{}') || jsonb_build_object('outcome', 'replayed',
      'eventId', e.id, 'kind', e.kind, 'undoUntil', app_iso(e.undo_until), 'changes', e.changes);
  END IF;
  SELECT * INTO d FROM menu_items WHERE id = target;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF action <> 'hide' THEN
    IF d.is_special THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('menu:specials', 0));
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('menu:size', 0));
  END IF;
  SELECT * INTO d FROM menu_items WHERE id = target FOR UPDATE;
  SELECT * INTO mo FROM menu_orders WHERE cuisine = d.cuisine FOR UPDATE;
  st := app_dish_state_of(d);

  IF action = 'put-on' THEN
    IF st <> 'draft' THEN
      RETURN jsonb_build_object('outcome', 'state', 'state', st, 'latest', app_dish_latest(target));
    END IF;
    IF (SELECT count(*) FROM menu_items WHERE on_menu) >= 100 THEN
      RETURN jsonb_build_object('outcome', 'menu-full', 'limit', 'menu');
    END IF;
    missing := app_dish_missing(d);
    IF jsonb_array_length(missing) > 0 THEN
      RETURN jsonb_build_object('outcome', 'not-ready', 'missing', missing);
    END IF;
    first_on := d.published_at IS NULL;
    UPDATE menu_items SET published_at = coalesce(published_at, now_), on_menu_since = now_,
      "position" = app_dish_end_position(d.cuisine, target), edited_at = now_, updated_by = app_user_id(),
      updated_at = now_
    WHERE id = target
    RETURNING * INTO d;
    made := app_dish_event(target, 'put-on', d.version, jsonb_build_object('first', first_on), undo, NULL, key);
  ELSIF action = 'hide' THEN
    IF st <> 'on' THEN
      RETURN jsonb_build_object('outcome', 'state', 'state', st, 'latest', app_dish_latest(target));
    END IF;
    IF char_length(reason) > 200 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problems', jsonb_build_array(
        jsonb_build_object('field', 'reason', 'code', 'FIELD_NOT_ALLOWED', 'why', 'length')));
    ELSIF NOT app_plain_text_ok(reason) THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problems', jsonb_build_array(
        jsonb_build_object('field', 'reason', 'code', 'FIELD_NOT_ALLOWED', 'why', 'characters')));
    END IF;
    -- Card orders waiting for payment that hold the dish (CP2).
    unpaid := coalesce((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number) ORDER BY o.number)
      FROM orders o
      WHERE o.status = 'PENDING_PAYMENT'
        AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.menu_item_id = target)), '[]');
    IF (SELECT coalesce(array_agg(x::uuid ORDER BY x::uuid), '{}')
        FROM jsonb_array_elements_text(coalesce(p -> 'expectedUnpaidOrderIds', '[]')) x)
      IS DISTINCT FROM (SELECT coalesce(array_agg((u ->> 'id')::uuid ORDER BY (u ->> 'id')::uuid), '{}')
        FROM jsonb_array_elements(unpaid) u) THEN
      -- The listed orders that stopped waiting (paid, or settled otherwise), by number for the words.
      RETURN jsonb_build_object('outcome', 'impact-changed', 'unpaidOrders', unpaid,
        'leftOrders', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'status', o.status)
          ORDER BY o.number)
          FROM orders o
          WHERE o.id IN (SELECT x::uuid FROM jsonb_array_elements_text(coalesce(p -> 'expectedUnpaidOrderIds', '[]')) x)
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(unpaid) u WHERE (u ->> 'id')::uuid = o.id)), '[]'));
    END IF;
    IF jsonb_array_length(unpaid) > 0 AND can_make IS NULL THEN
      RETURN jsonb_build_object('outcome', 'answer-needed', 'unpaidOrders', unpaid);
    END IF;
    UPDATE menu_items SET hidden_at = now_, hidden_by = app_user_id(), hidden_reason = reason, on_menu_since = NULL,
      edited_at = now_, updated_by = app_user_id(), updated_at = now_
    WHERE id = target
    RETURNING * INTO d;
    made := app_dish_event(target, 'hidden', d.version, jsonb_build_object('reason', reason,
      'kitchenCanMake', can_make, 'unpaidOrders', unpaid,
      'cancelledOrders', CASE WHEN can_make IS FALSE THEN unpaid ELSE '[]'::jsonb END), undo, NULL, key);
  ELSE
    IF st <> 'hidden' THEN
      RETURN jsonb_build_object('outcome', 'state', 'state', st, 'latest', app_dish_latest(target));
    END IF;
    IF (SELECT count(*) FROM menu_items WHERE on_menu) >= 100 THEN
      RETURN jsonb_build_object('outcome', 'menu-full', 'limit', 'menu');
    END IF;
    missing := app_dish_missing(d);
    IF jsonb_array_length(missing) > 0 THEN
      RETURN jsonb_build_object('outcome', 'not-ready', 'missing', missing);
    END IF;
    -- Sold out since before today's opening: ask first (CP6).
    IF NOT d.is_available AND coalesce(d.sold_out_at < coalesce(opens, 'infinity'::timestamp), true)
      AND NOT keep_sold_out THEN
      RETURN jsonb_build_object('outcome', 'sold-out-confirm', 'soldOutAt', app_iso(d.sold_out_at),
        'byId', d.sold_out_by, 'byName', (SELECT n.name FROM app_staff_names(ARRAY[d.sold_out_by]) n));
    END IF;
    UPDATE menu_items SET hidden_at = NULL, hidden_by = NULL, hidden_reason = NULL, on_menu_since = now_,
      "position" = app_dish_end_position(d.cuisine, target), edited_at = now_, updated_by = app_user_id(),
      updated_at = now_
    WHERE id = target
    RETURNING * INTO d;
    made := app_dish_event(target, 'put-back', d.version, jsonb_build_object('keptSoldOut', NOT d.is_available),
      undo, NULL, key);
  END IF;
  UPDATE menu_orders SET version = version + 1, updated_by = app_user_id(), updated_at = now_
  WHERE cuisine = d.cuisine
  RETURNING * INTO mo;

  RETURN jsonb_build_object('outcome', 'done', 'dishId', target, 'eventId', made, 'undoUntil', app_iso(undo),
    'kind', CASE action WHEN 'hide' THEN 'hidden' ELSE action END, 'was', st, 'state', app_dish_state_of(d),
    'title', d.title, 'slug', d.slug, 'cuisine', d.cuisine, 'isSpecial', d.is_special, 'version', d.version,
    'orderVersion', mo.version, 'unpaidOrders', unpaid, 'kitchenCanMake', can_make,
    'soldOut', CASE WHEN d.is_available THEN NULL ELSE jsonb_build_object('at', app_iso(d.sold_out_at),
      'byId', d.sold_out_by, 'byName', (SELECT n.name FROM app_staff_names(ARRAY[d.sold_out_by]) n)) END);
END
$$;

-- ---------------------------------------------------------------- app_delete_dish (§4.6)

CREATE OR REPLACE FUNCTION app_delete_dish(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  d menu_items%ROWTYPE;
  ordered integer;
  addresses text[];
  blocking jsonb;
  touched jsonb;
  saved integer;
BEGIN
  IF app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  SELECT * INTO d FROM menu_items WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF d.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('outcome', 'stale', 'latest', app_dish_latest(target));
  END IF;
  SELECT count(*) INTO ordered FROM order_items WHERE menu_item_id = target;
  IF ordered > 0 THEN
    RETURN jsonb_build_object('outcome', 'was-ordered', 'count', ordered);
  END IF;
  addresses := ARRAY[d.slug] || coalesce((SELECT array_agg(o.slug) FROM menu_item_old_slugs o
    WHERE o.menu_item_id = target), '{}');
  SELECT jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'status', app_campaign_status(c, now_))
      ORDER BY c.title) FILTER (WHERE app_campaign_status(c, now_) IN ('live', 'scheduled')),
    jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'status', app_campaign_status(c, now_))
      ORDER BY c.title) FILTER (WHERE app_campaign_status(c, now_) NOT IN ('live', 'scheduled'))
  INTO blocking, touched
  FROM campaigns c
  WHERE EXISTS (SELECT 1 FROM "_CampaignToMenuItem" l WHERE l."A" = c.id AND l."B" = target)
    OR app_href_dish_slug(c.cta_href) = ANY (addresses);
  IF blocking IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'in-campaign', 'campaigns', blocking);
  END IF;
  SELECT count(*) INTO saved FROM favorites WHERE menu_item_id = target;
  DELETE FROM menu_items WHERE id = target;
  IF d.on_menu THEN
    UPDATE menu_orders SET version = version + 1, updated_by = app_user_id(), updated_at = now_
    WHERE cuisine = d.cuisine;
  END IF;
  RETURN jsonb_build_object('outcome', 'done', 'dishId', target, 'title', d.title, 'slug', d.slug,
    'cuisine', d.cuisine, 'wasOnMenu', d.on_menu, 'state', app_dish_state_of(d), 'favorites', saved,
    'campaignsTouched', coalesce(touched, '[]'), 'oldSlugs', to_jsonb(addresses[2:]));
END
$$;

-- ---------------------------------------------------------------- app_save_menu_order (§4.7)

CREATE OR REPLACE FUNCTION app_save_menu_order(c "Cuisine", ids uuid[], expected integer, key uuid,
  undo_seconds integer DEFAULT 10) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  undo timestamp(3) := app_dish_undo_until(undo_seconds);
  k uuid := key;
  e menu_item_events%ROWTYPE;
  mo menu_orders%ROWTYPE;
  members uuid[];
  r record;
  total integer;
  moved integer := 0;
  lead uuid;
  made uuid;
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  IF key IS NULL OR c IS NULL THEN
    RAISE EXCEPTION 'app_save_menu_order needs a key and a category' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('dish-key:' || key::text, 0));
  SELECT * INTO e FROM menu_item_events WHERE idempotency_key = key;
  IF FOUND THEN
    IF e.actor_id IS DISTINCT FROM app_user_id() OR e.kind <> 'moved' OR e.changes ->> 'cuisine' IS DISTINCT FROM c::text THEN
      RETURN jsonb_build_object('outcome', 'key-used');
    END IF;
    SELECT * INTO mo FROM menu_orders WHERE cuisine = c;
    RETURN jsonb_build_object('outcome', 'replayed', 'cuisine', c, 'orderVersion', mo.version, 'eventId', e.id,
      'undoUntil', app_iso(e.undo_until));
  END IF;
  -- The tab's dishes, then its order row: the same order put on and hide lock in.
  PERFORM 1 FROM menu_items WHERE cuisine = c AND on_menu ORDER BY id FOR UPDATE;
  SELECT * INTO mo FROM menu_orders WHERE cuisine = c FOR UPDATE;
  IF mo.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('outcome', 'stale-order', 'cuisine', c, 'version', mo.version,
      'byId', mo.updated_by, 'byName', (SELECT n.name FROM app_staff_names(ARRAY[mo.updated_by]) n),
      'at', app_iso(mo.updated_at),
      'latest', to_jsonb(ARRAY(SELECT id FROM menu_items WHERE cuisine = c AND on_menu
        ORDER BY "position", title, id)));
  END IF;
  members := ARRAY(SELECT id FROM menu_items WHERE cuisine = c AND on_menu ORDER BY id);
  IF ids IS NULL OR cardinality(ids) <> cardinality(members)
    OR (SELECT count(DISTINCT x) FROM unnest(ids) x) <> cardinality(ids) OR NOT (ids <@ members) THEN
    RETURN jsonb_build_object('outcome', 'invalid', 'problems', jsonb_build_array(
      jsonb_build_object('field', 'dishIds', 'code', 'ORDER_MEMBERS')));
  END IF;
  total := cardinality(ids);
  FOR r IN SELECT m.id, m."position" AS was, o.n, m.version
    FROM unnest(ids) WITH ORDINALITY AS o(id, n) JOIN menu_items m ON m.id = o.id ORDER BY o.n LOOP
    IF r.was <> r.n * 1024 THEN
      UPDATE menu_items SET "position" = r.n * 1024, updated_at = now_ WHERE id = r.id;
      made := app_dish_event(r.id, 'moved', r.version, jsonb_build_object('cuisine', c, 'position', r.n,
        'of', total, 'from', r.was, 'to', r.n * 1024, 'orderVersion', mo.version + 1), undo, NULL, k);
      k := NULL;
      lead := coalesce(lead, made);
      moved := moved + 1;
    END IF;
  END LOOP;
  IF moved = 0 THEN
    RETURN jsonb_build_object('outcome', 'done', 'cuisine', c, 'orderVersion', mo.version, 'moved', 0,
      'unchanged', true, 'eventId', NULL, 'undoUntil', NULL);
  END IF;
  UPDATE menu_orders SET version = version + 1, updated_by = app_user_id(), updated_at = now_ WHERE cuisine = c
  RETURNING * INTO mo;
  RETURN jsonb_build_object('outcome', 'done', 'cuisine', c, 'orderVersion', mo.version, 'moved', moved,
    'unchanged', false, 'eventId', lead, 'undoUntil', app_iso(undo));
END
$$;

-- ---------------------------------------------------------------- app_undo_dish (§4.9)

-- The caller's own step from the last few seconds, once. Sold out and back on are undone through
-- the kitchen's service instead, which writes is_available itself.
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
          WHERE x.menu_item_id = d.id AND x.kind = 'hidden' ORDER BY x.at DESC, x.seq DESC LIMIT 1) END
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

-- ---------------------------------------------------------------- staff reads (§5)

-- What a change touches (§5.7), for staff: counts that row-level security would hide from them,
-- the card orders waiting for payment, and campaigns that feature the dish, link to its current or
-- old addresses, or name its price in their title or subtitle. The demo admin is told only of
-- demo and sample customers' orders, as `orders_read` shows it.
CREATE OR REPLACE FUNCTION app_dish_facts(target uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  now_ timestamp(3) := app_now();
  d menu_items%ROWTYPE;
  addresses text[];
  price_words text;
BEGIN
  IF app_role() NOT IN ('admin', 'content_editor', 'system') THEN
    RETURN NULL;
  END IF;
  SELECT * INTO d FROM menu_items WHERE id = target;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  addresses := ARRAY[d.slug] || coalesce((SELECT array_agg(o.slug ORDER BY o.replaced_at DESC)
    FROM menu_item_old_slugs o WHERE o.menu_item_id = target), '{}');
  price_words := '$' || to_char(d.price_cents / 100.0, 'FM999990.00');
  RETURN jsonb_build_object(
    'dishId', target,
    'ordered', (SELECT count(*) FROM order_items WHERE menu_item_id = target),
    'favorites', (SELECT count(*) FROM favorites WHERE menu_item_id = target),
    'unpaidOrders', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number) ORDER BY o.number)
      FROM orders o WHERE o.status = 'PENDING_PAYMENT'
        AND (NOT app_is_demo() OR app_shown_to_demo(o.user_id))
        AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.menu_item_id = target)), '[]'),
    'oldSlugs', to_jsonb(addresses[2:]),
    'priceWords', price_words,
    'campaigns', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title,
        'subtitle', c.subtitle, 'placement', c.placement, 'status', app_campaign_status(c, now_),
        'features', EXISTS (SELECT 1 FROM "_CampaignToMenuItem" l WHERE l."A" = c.id AND l."B" = target),
        'button', coalesce(app_href_dish_slug(c.cta_href) = ANY (addresses), false),
        'buttonHref', CASE WHEN app_href_dish_slug(c.cta_href) = ANY (addresses) THEN c.cta_href END,
        'text', strpos(c.title || ' ' || coalesce(c.subtitle, ''), price_words) > 0,
        'couponId', c.coupon_id, 'couponCode', cp.code, 'couponCuisines', to_jsonb(cp.cuisines),
        'couponType', cp.type, 'couponValue', cp.value)
        ORDER BY c.title)
      FROM campaigns c LEFT JOIN coupons cp ON cp.id = c.coupon_id
      WHERE EXISTS (SELECT 1 FROM "_CampaignToMenuItem" l WHERE l."A" = c.id AND l."B" = target)
        OR app_href_dish_slug(c.cta_href) = ANY (addresses)
        OR strpos(c.title || ' ' || coalesce(c.subtitle, ''), price_words) > 0), '[]'));
END
$$;

-- List rows' counts (A121): orders and favorites are row-level secured, so staff count them here.
CREATE OR REPLACE FUNCTION app_dish_counts(ids uuid[]) RETURNS TABLE (id uuid, ordered integer, favorites integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT m.id,
      (SELECT count(*)::integer FROM order_items oi WHERE oi.menu_item_id = m.id),
      (SELECT count(*)::integer FROM favorites f WHERE f.menu_item_id = m.id)
    FROM menu_items m
    WHERE m.id = ANY (ids) AND app_role() IN ('admin', 'content_editor', 'system')
  $$;

-- Checkout locks the dishes it prices (§9.2), so a hide or a price change waits for an order being
-- placed and the other way round. Customers can't lock rows through row-level security.
CREATE OR REPLACE FUNCTION app_lock_dishes(ids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  PERFORM 1 FROM menu_items WHERE id = ANY (ids) ORDER BY id FOR SHARE;
END
$$;

-- ---------------------------------------------------------------- row-level security (§17.2)

-- Drafts reach no visitor, customer, partner, kitchen or support read.
ALTER TABLE "menu_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_items_read ON "menu_items" FOR SELECT
  USING (published_at IS NOT NULL OR (SELECT app_role()) IN ('admin', 'content_editor', 'system'));
CREATE POLICY menu_items_update ON "menu_items" FOR UPDATE
  USING ((SELECT app_role()) IN ('admin', 'kitchen', 'system'))
  WITH CHECK ((SELECT app_role()) IN ('admin', 'kitchen', 'system'));

ALTER TABLE "menu_item_photos" ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_item_photos_read ON "menu_item_photos" FOR SELECT
  USING (EXISTS (SELECT 1 FROM menu_items m WHERE m.id = menu_item_id)
    AND (removed_at IS NULL OR (SELECT app_role()) IN ('admin', 'content_editor', 'system')));

ALTER TABLE "menu_item_old_slugs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_item_old_slugs_read ON "menu_item_old_slugs" FOR SELECT
  USING (EXISTS (SELECT 1 FROM menu_items m WHERE m.id = menu_item_id));

ALTER TABLE "menu_item_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_item_events_read ON "menu_item_events" FOR SELECT
  USING ((SELECT app_role()) IN ('admin', 'content_editor', 'system'));

ALTER TABLE "menu_orders" ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_orders_read ON "menu_orders" FOR SELECT
  USING ((SELECT app_role()) IN ('admin', 'content_editor', 'system'));

-- ---------------------------------------------------------------- a hide's cancellations (§4.5, CP2)

-- "No, cancel them now" cancels the hidden dish's unpaid card orders with their own reason.
ALTER TABLE "orders" DROP CONSTRAINT "orders_cancel_reason",
  ADD CONSTRAINT "orders_cancel_reason" CHECK (
    "cancel_reason" IS NULL
    OR "cancel_reason" IN ('customer', 'payment-expired', 'account-deleted', 'staff', 'kitchen-refused', 'account-banned',
      'dish-off-menu')
  );

-- ---------------------------------------------------------------- the nightly cleanup (§6.5)

-- The cleanup deleted these uploads' files: their removed photos can no longer be put back.
CREATE OR REPLACE FUNCTION app_mark_menu_photo_files_deleted(ids uuid[]) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  marked integer;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform marks photo files deleted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE menu_item_photos SET file_deleted_at = app_now()
  WHERE upload_id = ANY (ids) AND removed_at IS NOT NULL AND file_deleted_at IS NULL;
  GET DIAGNOSTICS marked = ROW_COUNT;
  RETURN marked;
END
$$;

-- ---------------------------------------------------------------- grants (three roles)

REVOKE ALL ON FUNCTION app_dish_address_ok(text), app_credit_link_ok(text), app_photo_url_ok(text),
  app_plain_text_ok(text), app_upload_url_ok(text, text), app_href_dish_slug(text), app_dish_undo_until(integer), app_dish_state_of(menu_items), app_dish_actor(),
  app_dish_event(uuid, text, integer, jsonb, timestamp(3), uuid, uuid, text, text), app_dish_latest(uuid),
  app_dish_brief(uuid), app_dish_end_position("Cuisine", uuid), app_dish_photo_list(uuid),
  app_dish_sync_images(uuid), app_dish_changes(menu_items, menu_items), app_dish_missing(menu_items),
  app_credit_problems(jsonb, text), menu_items_slug_free(), menu_item_old_slugs_free(), menu_items_guard_write(),
  menu_items_note_availability(), app_save_dish(jsonb), app_duplicate_dish(uuid, uuid, uuid, text[], text[]),
  app_change_dish_price(uuid, integer, integer, text, uuid, integer),
  app_dish_state(uuid, text, jsonb, uuid, integer), app_delete_dish(uuid, integer),
  app_save_menu_order("Cuisine", uuid[], integer, uuid, integer), app_undo_dish(uuid, integer),
  app_dish_facts(uuid), app_dish_counts(uuid[]), app_lock_dishes(uuid[]),
  app_mark_menu_photo_files_deleted(uuid[])
  FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_dish_address_ok(text), app_credit_link_ok(text), app_photo_url_ok(text),
      app_href_dish_slug(text), app_dish_state_of(menu_items), app_save_dish(jsonb),
      app_duplicate_dish(uuid, uuid, uuid, text[], text[]),
      app_change_dish_price(uuid, integer, integer, text, uuid, integer),
      app_dish_state(uuid, text, jsonb, uuid, integer), app_delete_dish(uuid, integer),
      app_save_menu_order("Cuisine", uuid[], integer, uuid, integer), app_undo_dish(uuid, integer),
      app_dish_facts(uuid), app_dish_counts(uuid[]), app_lock_dishes(uuid[]),
      app_mark_menu_photo_files_deleted(uuid[])
      TO foodz_app;
    -- The app writes only the kitchen's switch; every other dish write is a function above.
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "menu_items" FROM foodz_app;
    GRANT UPDATE ("is_available", "sold_out_at", "sold_out_by", "updated_at") ON "menu_items" TO foodz_app;
    REVOKE ALL ON "menu_item_photos", "menu_item_old_slugs", "menu_item_events", "menu_orders" FROM foodz_app;
    GRANT SELECT ON "menu_item_photos", "menu_item_old_slugs", "menu_item_events", "menu_orders" TO foodz_app;
    REVOKE ALL ON "app_settings" FROM foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON "app_settings" FROM foodz_readonly;
    REVOKE ALL ON "menu_item_photos", "menu_item_old_slugs", "menu_item_events", "menu_orders" FROM foodz_readonly;
  END IF;
END
$$;
