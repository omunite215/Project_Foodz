-- F15: site content (brief §4, C §1, §16). Six pages and two site texts, each a row of
-- content_pages holding a working copy staff edit, and insert-only content_versions holding what
-- customers see. Every write goes through the definer functions below; customers, partners and
-- guests read two security-barrier views (row-level security and grants are the next file).
-- Deviations: no snapshots, events, notes, acceptance or Home (cut, brief §3);
-- content_versions.content_html stays (the seed and its tests still read it) with a default.

-- ---------------------------------------------------------------- content_pages

ALTER TABLE "content_pages"
  ADD COLUMN "kind" TEXT,
  ADD COLUMN "working_copy" JSONB,
  ADD COLUMN "search_title" TEXT,
  ADD COLUMN "search_description" TEXT,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "has_changes" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "restored_from" INTEGER,
  ADD COLUMN "updated_by" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;

-- ---------------------------------------------------------------- content_versions

ALTER TABLE "content_versions"
  ADD COLUMN "how" TEXT NOT NULL DEFAULT 'SEED',
  ADD COLUMN "search_title" TEXT,
  ADD COLUMN "search_description" TEXT,
  ADD COLUMN "word_count" INTEGER,
  ADD COLUMN "restored_from" INTEGER,
  ADD COLUMN "idempotency_key" UUID UNIQUE,
  ALTER COLUMN "published_by_id" DROP NOT NULL,
  ALTER COLUMN "content_html" SET DEFAULT '';
ALTER TABLE "content_versions"
  ADD CONSTRAINT "content_versions_how" CHECK ("how" IN ('CHANGES', 'RESTORED', 'SEED', 'MIGRATION')),
  ADD CONSTRAINT "content_versions_words" CHECK ("word_count" IS NULL OR "word_count" BETWEEN 0 AND 15000);

-- Words in a stored document's text nodes, for the back-fill (the service counts from then on).
CREATE OR REPLACE FUNCTION app_doc_words(doc jsonb) RETURNS integer
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT app_blog_word_count(app_blog_text(doc)) $$;

UPDATE "content_versions" v SET "word_count" = least(app_doc_words(v."content"), 15000)
  FROM "content_pages" p WHERE p."id" = v."page_id";

-- ---------------------------------------------------------------- site_settings (C §1.10)

ALTER TABLE "site_settings"
  ADD COLUMN "contact_line" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "hours_note" TEXT,
  ADD COLUMN "footer_line" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "sharing_upload_id" UUID REFERENCES "uploads"("id") ON DELETE SET NULL,
  ADD COLUMN "sharing_alt" TEXT,
  ADD COLUMN "sharing_credit" JSONB;

UPDATE "site_settings" SET
  "contact_line" = 'Questions about an order, allergies or catering? Send us a message and we''ll reply by email.',
  "footer_line" = 'Korean, Thai and Vietnamese food, cooked to order and delivered hot in Boston.',
  -- E.164 only when the digits read as a US number; anything else is kept and flagged (C §1.8).
  "contact_phone" = CASE
    WHEN '+' || regexp_replace("contact_phone", '[^0-9]', '', 'g') ~ '^\+1[2-9][0-9]{9}$'
      THEN '+' || regexp_replace("contact_phone", '[^0-9]', '', 'g')
    ELSE "contact_phone" END,
  "contact_email" = lower("contact_email");

-- ---------------------------------------------------------------- back-fill (C §1.8)

-- Existing pages keep their versions; the working copy is the live version's.
UPDATE "content_pages" p SET
  "kind" = 'PAGE',
  "working_copy" = coalesce(v."content", '{"type":"doc","content":[]}'::jsonb),
  "title" = coalesce(v."title", p."title")
FROM "content_pages" q LEFT JOIN "content_versions" v ON v."id" = q."published_version_id"
WHERE q."id" = p."id";

-- A page a database never seeded gets its row and no live version ("Not set up yet").
INSERT INTO "content_pages" ("id", "slug", "title", "kind", "working_copy", "updated_at")
SELECT gen_random_uuid(), s.slug, s.title, 'PAGE', '{"type":"doc","content":[]}'::jsonb, timezone('UTC', now())
FROM (VALUES ('terms', 'Terms and Conditions'), ('privacy', 'Privacy Policy'),
  ('refund-policy', 'Refund policy'), ('faq', 'FAQ'), ('about', 'About Foodz'),
  ('partner-terms', 'Partner Terms')) AS s(slug, title)
WHERE NOT EXISTS (SELECT 1 FROM "content_pages" p WHERE p."slug" = s.slug);

-- The two site texts, with v1 from the store settings when there are any (C §1.8.4).
INSERT INTO "content_pages" ("id", "slug", "title", "kind", "working_copy", "updated_at")
SELECT gen_random_uuid(), s.slug, s.title, 'SITE_TEXT', s.copy, timezone('UTC', now())
FROM (
  SELECT 'contact-and-footer' AS slug, 'Contact and footer' AS title, coalesce((
    SELECT jsonb_build_object('phone', contact_phone, 'email', contact_email,
      'contactLine', contact_line, 'hoursNote', hours_note, 'footerLine', footer_line)
    FROM site_settings WHERE id = 1),
    jsonb_build_object('phone', '', 'email', '', 'contactLine', '', 'hoursNote', NULL, 'footerLine', '')) AS copy
  UNION ALL
  SELECT 'search-and-sharing', 'Search and sharing', coalesce((
    SELECT jsonb_build_object('homeTitle', coalesce(seo ->> 'title', ''),
      'description', coalesce(seo ->> 'description', ''), 'picture', NULL)
    FROM site_settings WHERE id = 1),
    jsonb_build_object('homeTitle', '', 'description', '', 'picture', NULL))
) AS s
WHERE NOT EXISTS (SELECT 1 FROM "content_pages" p WHERE p."slug" = s.slug);

INSERT INTO "content_versions" ("id", "page_id", "version", "title", "content", "how", "published_at")
SELECT gen_random_uuid(), p."id", 1, p."title", p."working_copy", 'MIGRATION', timezone('UTC', now())
FROM "content_pages" p
WHERE p."kind" = 'SITE_TEXT' AND p."published_version_id" IS NULL
  AND EXISTS (SELECT 1 FROM site_settings WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM "content_versions" v WHERE v."page_id" = p."id");
UPDATE "content_pages" p SET "published_version_id" = v."id"
FROM "content_versions" v
WHERE v."page_id" = p."id" AND p."kind" = 'SITE_TEXT' AND p."published_version_id" IS NULL;

-- ---------------------------------------------------------------- constraints after the back-fill

ALTER TABLE "content_pages"
  ALTER COLUMN "kind" SET NOT NULL,
  ALTER COLUMN "working_copy" SET NOT NULL,
  DROP COLUMN "draft",
  ADD CONSTRAINT "content_pages_slug" CHECK ("slug" IN ('terms', 'privacy', 'refund-policy', 'faq',
    'about', 'partner-terms', 'contact-and-footer', 'search-and-sharing')),
  ADD CONSTRAINT "content_pages_kind" CHECK ("kind" IN ('PAGE', 'SITE_TEXT')
    AND ("kind" = 'PAGE') = ("slug" IN ('terms', 'privacy', 'refund-policy', 'faq', 'about', 'partner-terms'))),
  ADD CONSTRAINT "content_pages_copy" CHECK (jsonb_typeof("working_copy") = 'object'
    AND pg_column_size("working_copy") <= 409600),
  ADD CONSTRAINT "content_pages_title" CHECK (char_length("title") <= 120),
  ADD CONSTRAINT "content_pages_search" CHECK (("kind" = 'PAGE' AND "slug" <> 'partner-terms')
    OR ("search_title" IS NULL AND "search_description" IS NULL)),
  ADD CONSTRAINT "content_pages_search_lengths" CHECK (char_length("search_title") <= 120
    AND char_length("search_description") <= 320);

ALTER TABLE "content_pages" DROP CONSTRAINT "content_pages_published_version_id_fkey";
ALTER TABLE "content_pages" ADD CONSTRAINT "content_pages_published_version_id_fkey"
  FOREIGN KEY ("published_version_id") REFERENCES "content_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- F13 left blog_posts.content_html unused (default '', nothing writes or reads it): dropped.
ALTER TABLE "blog_posts" DROP COLUMN "content_html";

-- ---------------------------------------------------------------- triggers

-- Versions are insert-only, even for the owner; only a fixture clear (or a test simulating an
-- older database) under foodz.seed_clear may change one.
CREATE OR REPLACE FUNCTION content_history_immutable() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  IF current_setting('foodz.seed_clear', true) = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  RAISE EXCEPTION 'permission denied: content versions are append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER content_versions_immutable BEFORE UPDATE OR DELETE ON "content_versions"
  FOR EACH ROW EXECUTE FUNCTION content_history_immutable();

-- A new version takes the next number for its page, whatever the writer sent.
CREATE OR REPLACE FUNCTION content_version_rules() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
DECLARE
  top integer;
BEGIN
  SELECT max(version) INTO top FROM content_versions WHERE page_id = NEW.page_id;
  IF NEW.version IS NULL OR NEW.version <= coalesce(top, 0) THEN
    NEW.version := coalesce(top, 0) + 1;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER content_version_rules BEFORE INSERT ON "content_versions"
  FOR EACH ROW EXECUTE FUNCTION content_version_rules();

-- Items are fixed: never deleted, and an item never changes its id, slug or kind.
CREATE OR REPLACE FUNCTION content_pages_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'permission denied: site content items are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id <> OLD.id OR NEW.slug <> OLD.slug OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'permission denied: an item keeps its slug and kind' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER content_pages_guard BEFORE UPDATE OR DELETE ON "content_pages"
  FOR EACH ROW EXECUTE FUNCTION content_pages_guard();

-- ---------------------------------------------------------------- public views (C §1.7)

-- One row per item with a live version: what customers, partners and guests read. No working
-- copy, no staff id.
CREATE VIEW content_public_items WITH (security_barrier = true) AS
SELECT p.slug, p.kind, v.id AS live_version_id, v.version, v.title, v.content,
  v.search_title, v.search_description, v.published_at, v.how, v.word_count,
  (SELECT min(f.published_at) FROM content_versions f WHERE f.page_id = p.id) AS first_published_at
FROM content_pages p
JOIN content_versions v ON v.id = p.published_version_id;

-- Every version of the items (all were public once), without who published it.
CREATE VIEW content_public_versions WITH (security_barrier = true) AS
SELECT p.slug, p.kind, v.id, v.version, v.title, v.content, v.search_title,
  v.search_description, v.published_at, v.how, v.word_count, v.restored_from
FROM content_versions v
JOIN content_pages p ON p.id = v.page_id;

-- ---------------------------------------------------------------- the writers (C §16.3)

-- CONTENT_EDITOR and a real ADMIN write; the demo admin never does.
CREATE OR REPLACE FUNCTION app_content_writer() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT app_role() IN ('content_editor', 'admin') AND NOT app_is_demo() $$;

-- What SQL repeats of the service's shape rules (C §3.9); null when the copy may be stored.
CREATE OR REPLACE FUNCTION app_content_copy_problem(item text, copy jsonb) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  AS $$
DECLARE
  keys text[];
BEGIN
  IF copy IS NULL OR jsonb_typeof(copy) <> 'object' THEN RETURN 'shape'; END IF;
  IF pg_column_size(copy) > 409600 THEN RETURN 'too-long'; END IF;
  SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO keys FROM jsonb_object_keys(copy) AS k;
  IF item IN ('terms', 'privacy', 'refund-policy', 'faq', 'about', 'partner-terms') THEN
    IF keys <> ARRAY['content', 'type'] OR copy ->> 'type' <> 'doc'
      OR jsonb_typeof(copy -> 'content') <> 'array' THEN
      RETURN 'shape';
    END IF;
    IF jsonb_path_exists(copy, 'strict $.** ? (@.type == "picture" || @.type == "image")') THEN
      RETURN 'picture';
    END IF;
    IF jsonb_path_exists(copy, 'strict $.** ? (@.attrs.id != null)') THEN RETURN 'shape'; END IF;
    RETURN NULL;
  ELSIF item = 'contact-and-footer' THEN
    IF keys <> ARRAY['contactLine', 'email', 'footerLine', 'hoursNote', 'phone'] THEN RETURN 'keys'; END IF;
    RETURN NULL;
  ELSIF item = 'search-and-sharing' THEN
    IF keys <> ARRAY['description', 'homeTitle', 'picture'] THEN RETURN 'keys'; END IF;
    IF jsonb_typeof(copy -> 'picture') NOT IN ('null', 'object') THEN RETURN 'shape'; END IF;
    RETURN NULL;
  END IF;
  RETURN 'slug';
END
$$;

-- The working copy differs from the live version (title, document or values, search fields).
CREATE OR REPLACE FUNCTION app_content_differs(p content_pages) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT coalesce((
      SELECT v.title IS DISTINCT FROM p.title OR v.content IS DISTINCT FROM p.working_copy
        OR v.search_title IS DISTINCT FROM p.search_title
        OR v.search_description IS DISTINCT FROM p.search_description
      FROM content_versions v WHERE v.id = p.published_version_id), true)
  $$;

-- STALE_VERSION's facts: who saved last, when, and the version to reload.
CREATE OR REPLACE FUNCTION app_content_stale(p content_pages) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'stale', 'latestVersion', p.version,
      'at', app_iso(p.updated_at),
      'by', (SELECT left(u.name, 120) FROM users u WHERE u.id = p.updated_by))
  $$;

-- Saves the working copy (C §5.1, no snapshot or ordering key: cut).
CREATE OR REPLACE FUNCTION app_content_save(item text, expected integer, new_title text,
  copy jsonb, new_search_title text, new_search_description text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  p content_pages%ROWTYPE;
  problem text;
BEGIN
  IF NOT app_content_writer() THEN
    RETURN jsonb_build_object('outcome', CASE WHEN app_is_demo() THEN 'demo' ELSE 'not-allowed' END);
  END IF;
  SELECT * INTO p FROM content_pages WHERE slug = item FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF p.version <> expected THEN RETURN app_content_stale(p); END IF;
  problem := app_content_copy_problem(item, copy);
  IF problem IS NOT NULL THEN RETURN jsonb_build_object('outcome', 'invalid', 'problem', problem); END IF;
  IF p.kind = 'PAGE' THEN
    IF new_title IS NULL OR char_length(new_title) > 120 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'title');
    END IF;
    IF item = 'partner-terms' AND (new_search_title IS NOT NULL OR new_search_description IS NOT NULL) THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'search');
    END IF;
    IF char_length(new_search_title) > 120 OR char_length(new_search_description) > 320 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'search');
    END IF;
    p.title := new_title;
    p.search_title := new_search_title;
    p.search_description := new_search_description;
  ELSIF item = 'search-and-sharing'
    AND (copy -> 'picture' ->> 'uploadId') IS DISTINCT FROM (p.working_copy -> 'picture' ->> 'uploadId')
    AND copy -> 'picture' <> 'null'::jsonb THEN
    -- Only Add picture names a new upload, so a working copy never points at another's file.
    RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'picture');
  END IF;
  p.working_copy := copy;
  UPDATE content_pages SET title = p.title, working_copy = copy, search_title = p.search_title,
    search_description = p.search_description, version = p.version + 1,
    has_changes = app_content_differs(p),
    restored_from = CASE WHEN p.restored_from IS NOT NULL AND EXISTS (
      SELECT 1 FROM content_versions v WHERE v.page_id = p.id AND v.version = p.restored_from
        AND v.content = copy AND v.title = p.title) THEN p.restored_from END,
    updated_by = app_user_id(), updated_at = app_now()
  WHERE id = p.id;
  RETURN jsonb_build_object('outcome', 'done', 'version', p.version + 1,
    'hasChanges', app_content_differs(p));
END
$$;

-- Publishes the working copy (C §5.4, §5.5): a new version, the pointer, and for the two site
-- texts the store settings' columns by name, in the caller's transaction.
CREATE OR REPLACE FUNCTION app_content_publish(item text, expected integer,
  expected_live integer, key uuid, words integer, settings jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  p content_pages%ROWTYPE;
  live integer;
  done content_versions%ROWTYPE;
  next_version integer;
  how text;
  new_id uuid := gen_random_uuid();
  problem text;
  upload uuid;
BEGIN
  IF NOT app_content_writer() THEN
    RETURN jsonb_build_object('outcome', CASE WHEN app_is_demo() THEN 'demo' ELSE 'not-allowed' END);
  END IF;
  IF item IN ('terms', 'privacy', 'partner-terms') AND app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'admin-only');
  END IF;
  SELECT * INTO p FROM content_pages WHERE slug = item FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF p.kind = 'SITE_TEXT' THEN PERFORM 1 FROM site_settings WHERE id = 1 FOR UPDATE; END IF;
  -- A replay answers the first result.
  SELECT * INTO done FROM content_versions WHERE idempotency_key = key;
  IF FOUND THEN
    IF done.page_id <> p.id THEN RETURN jsonb_build_object('outcome', 'conflict'); END IF;
    RETURN jsonb_build_object('outcome', 'replayed', 'version', done.version, 'how', done.how);
  END IF;
  IF p.version <> expected THEN RETURN app_content_stale(p); END IF;
  SELECT v.version INTO live FROM content_versions v WHERE v.id = p.published_version_id;
  IF live IS DISTINCT FROM expected_live THEN
    RETURN app_content_stale(p) || jsonb_build_object('liveVersion', live);
  END IF;
  IF NOT p.has_changes AND p.published_version_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'nothing');
  END IF;
  problem := app_content_copy_problem(item, p.working_copy);
  IF problem IS NOT NULL THEN RETURN jsonb_build_object('outcome', 'invalid', 'problem', problem); END IF;
  IF p.kind = 'PAGE' THEN
    IF words IS NULL OR words NOT BETWEEN 30 AND 15000 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'words');
    END IF;
    IF char_length(p.title) NOT BETWEEN 3 AND 60 OR char_length(p.search_title) > 60
      OR char_length(p.search_description) NOT BETWEEN 50 AND 160 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'title');
    END IF;
  ELSIF item = 'contact-and-footer' THEN
    IF settings IS NULL OR coalesce(settings ->> 'contactPhone', '') !~ '^\+1[2-9][0-9]{9}$'
      OR coalesce(settings ->> 'contactEmail', '') !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      OR settings ->> 'contactEmail' <> lower(settings ->> 'contactEmail')
      OR char_length(settings ->> 'contactLine') NOT BETWEEN 40 AND 160
      OR char_length(settings ->> 'footerLine') NOT BETWEEN 20 AND 120
      OR char_length(settings ->> 'hoursNote') > 120 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'settings');
    END IF;
  ELSIF item = 'search-and-sharing' THEN
    IF settings IS NULL OR char_length(settings ->> 'seoTitle') NOT BETWEEN 10 AND 60
      OR char_length(settings ->> 'seoDescription') NOT BETWEEN 50 AND 160 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'settings');
    END IF;
    upload := nullif(settings ->> 'sharingUploadId', '')::uuid;
    IF upload IS NOT NULL AND (upload::text IS DISTINCT FROM p.working_copy -> 'picture' ->> 'uploadId'
      OR NOT EXISTS (SELECT 1 FROM uploads u WHERE u.id = upload AND u.status = 'READY'
        AND u.purpose = 'SITE_IMAGE')) THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'picture');
    END IF;
  END IF;

  how := CASE WHEN p.restored_from IS NOT NULL THEN 'RESTORED' ELSE 'CHANGES' END;
  SELECT coalesce(max(v.version), 0) + 1 INTO next_version FROM content_versions v WHERE v.page_id = p.id;
  INSERT INTO content_versions (id, page_id, version, title, content, published_by_id, published_at,
    how, search_title, search_description, word_count, restored_from, idempotency_key)
  VALUES (new_id, p.id, next_version, p.title, p.working_copy, app_user_id(), app_now(), how,
    p.search_title, p.search_description, CASE WHEN p.kind = 'PAGE' THEN words END,
    p.restored_from, key);
  UPDATE content_pages SET published_version_id = new_id, has_changes = false,
    restored_from = NULL, version = p.version + 1, updated_by = app_user_id(), updated_at = app_now()
  WHERE id = p.id;

  IF item = 'contact-and-footer' THEN
    UPDATE site_settings SET contact_phone = settings ->> 'contactPhone',
      contact_email = settings ->> 'contactEmail', contact_line = settings ->> 'contactLine',
      hours_note = nullif(settings ->> 'hoursNote', ''), footer_line = settings ->> 'footerLine',
      updated_by_id = app_user_id(), updated_at = app_now()
    WHERE id = 1;
  ELSIF item = 'search-and-sharing' THEN
    UPDATE site_settings SET
      seo = jsonb_build_object('title', settings ->> 'seoTitle', 'description', settings ->> 'seoDescription'),
      sharing_upload_id = upload, sharing_alt = nullif(settings ->> 'sharingAlt', ''),
      sharing_credit = CASE WHEN jsonb_typeof(settings -> 'sharingCredit') = 'object'
        THEN settings -> 'sharingCredit' END,
      updated_by_id = app_user_id(), updated_at = app_now()
    WHERE id = 1;
  END IF;
  RETURN jsonb_build_object('outcome', 'done', 'version', next_version, 'how', how,
    'itemVersion', p.version + 1);
END
$$;

-- The working copy back to the live version (C §5.6, no snapshot or Undo: cut).
CREATE OR REPLACE FUNCTION app_content_discard(item text, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  p content_pages%ROWTYPE;
  v content_versions%ROWTYPE;
BEGIN
  IF NOT app_content_writer() THEN
    RETURN jsonb_build_object('outcome', CASE WHEN app_is_demo() THEN 'demo' ELSE 'not-allowed' END);
  END IF;
  SELECT * INTO p FROM content_pages WHERE slug = item FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF p.version <> expected THEN RETURN app_content_stale(p); END IF;
  SELECT * INTO v FROM content_versions WHERE id = p.published_version_id;
  IF NOT FOUND OR NOT p.has_changes THEN RETURN jsonb_build_object('outcome', 'nothing'); END IF;
  UPDATE content_pages SET title = v.title, working_copy = v.content, search_title = v.search_title,
    search_description = v.search_description, has_changes = false, restored_from = NULL,
    version = p.version + 1, updated_by = app_user_id(), updated_at = app_now()
  WHERE id = p.id;
  RETURN jsonb_build_object('outcome', 'done', 'version', p.version + 1);
END
$$;

-- vK into the working copy; never publishes (C §5.7).
CREATE OR REPLACE FUNCTION app_content_restore(item text, expected integer, from_version integer)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  p content_pages%ROWTYPE;
  v content_versions%ROWTYPE;
BEGIN
  IF NOT app_content_writer() THEN
    RETURN jsonb_build_object('outcome', CASE WHEN app_is_demo() THEN 'demo' ELSE 'not-allowed' END);
  END IF;
  SELECT * INTO p FROM content_pages WHERE slug = item FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF p.version <> expected THEN RETURN app_content_stale(p); END IF;
  SELECT * INTO v FROM content_versions WHERE page_id = p.id AND version = from_version;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF v.id = p.published_version_id OR (v.content = p.working_copy AND v.title = p.title
    AND v.search_title IS NOT DISTINCT FROM p.search_title
    AND v.search_description IS NOT DISTINCT FROM p.search_description) THEN
    RETURN jsonb_build_object('outcome', 'nothing');
  END IF;
  p.title := v.title;
  p.working_copy := v.content;
  p.search_title := CASE WHEN item = 'partner-terms' THEN NULL ELSE v.search_title END;
  p.search_description := CASE WHEN item = 'partner-terms' THEN NULL ELSE v.search_description END;
  -- A picture in an old version stays only while its upload is still a ready sharing picture.
  UPDATE content_pages SET title = p.title, working_copy = p.working_copy,
    search_title = p.search_title, search_description = p.search_description,
    has_changes = app_content_differs(p), restored_from = from_version,
    version = p.version + 1, updated_by = app_user_id(), updated_at = app_now()
  WHERE id = p.id;
  RETURN jsonb_build_object('outcome', 'done', 'version', p.version + 1, 'fromVersion', from_version);
END
$$;

-- Add picture (C §5.9): the caller's own ready SITE_IMAGE upload becomes the working copy's
-- picture, with its description and credit to fill in.
CREATE OR REPLACE FUNCTION app_content_attach_picture(expected integer, upload uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  p content_pages%ROWTYPE;
  u uploads%ROWTYPE;
BEGIN
  IF NOT app_content_writer() THEN
    RETURN jsonb_build_object('outcome', CASE WHEN app_is_demo() THEN 'demo' ELSE 'not-allowed' END);
  END IF;
  SELECT * INTO p FROM content_pages WHERE slug = 'search-and-sharing' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF p.version <> expected THEN RETURN app_content_stale(p); END IF;
  SELECT * INTO u FROM uploads WHERE id = upload;
  IF NOT FOUND OR u.owner_id IS DISTINCT FROM app_user_id() OR u.status <> 'READY'
    OR u.purpose <> 'SITE_IMAGE' THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF coalesce(u.width, 0) < 1200 OR coalesce(u.height, 0) < 630 THEN
    RETURN jsonb_build_object('outcome', 'too-small', 'width', u.width, 'height', u.height);
  END IF;
  p.working_copy := jsonb_set(p.working_copy, '{picture}',
    jsonb_build_object('uploadId', upload, 'alt', '', 'credit', NULL));
  UPDATE content_pages SET working_copy = p.working_copy, has_changes = app_content_differs(p),
    restored_from = NULL, version = p.version + 1, updated_by = app_user_id(), updated_at = app_now()
  WHERE id = p.id;
  RETURN jsonb_build_object('outcome', 'done', 'version', p.version + 1);
END
$$;

-- The list's states for the demo admin, who reads no working copy (C §16.3).
CREATE OR REPLACE FUNCTION app_content_item_states()
  RETURNS TABLE (slug text, kind text, title text, has_live boolean, has_changes boolean,
    live_version integer, published_at timestamp(3), updated_at timestamp(3))
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT p.slug, p.kind, coalesce(v.title, p.title), v.id IS NOT NULL, p.has_changes, v.version,
      v.published_at, p.updated_at
    FROM content_pages p
    LEFT JOIN content_versions v ON v.id = p.published_version_id
    WHERE app_role() IN ('content_editor', 'admin', 'system')
  $$;
