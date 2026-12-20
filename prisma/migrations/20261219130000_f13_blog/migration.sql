-- F13: the blog and its editor (brief §4). Posts are edited in place: the row is what staff write
-- and, once public, what readers get. Visitors read two security-barrier views; staff read and
-- write the tables under row-level security, with CHECKs and triggers holding every rule SQL can
-- express. (Deviation from the contract: write policies instead of definer functions.)

-- ---------------------------------------------------------------- blog_posts

-- Only a published post keeps its publish date: a draft carrying one would turn public below.
UPDATE "blog_posts" SET "published_at" = NULL WHERE "status" <> 'PUBLISHED';
ALTER TABLE "blog_posts" RENAME COLUMN "published_at" TO "first_published_at";

ALTER TABLE "blog_posts"
  ALTER COLUMN "title" DROP NOT NULL,
  ALTER COLUMN "slug" DROP NOT NULL,
  ALTER COLUMN "excerpt" DROP NOT NULL,
  ALTER COLUMN "content" SET DEFAULT '{"type":"doc","content":[]}'::jsonb,
  ALTER COLUMN "content_html" SET DEFAULT '',
  ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "word_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cover_upload_id" UUID REFERENCES "uploads"("id") ON DELETE RESTRICT,
  ADD COLUMN "cover_alt" TEXT,
  ADD COLUMN "cover_decorative" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "credit_source" "PhotoCreditSource",
  ADD COLUMN "credit_author" TEXT,
  ADD COLUMN "credit_author_url" TEXT,
  ADD COLUMN "credit_original_url" TEXT,
  ADD COLUMN "credit_title" TEXT,
  ADD COLUMN "credit_license" "PhotoLicense",
  ADD COLUMN "search_title" TEXT,
  ADD COLUMN "search_description" TEXT,
  ADD COLUMN "scheduled_for" TIMESTAMP(3),
  ADD COLUMN "scheduled_by" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN "unpublished_at" TIMESTAMP(3),
  ADD COLUMN "unpublished_by" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN "unpublished_reason" TEXT,
  ADD COLUMN "deleted_at" TIMESTAMP(3),
  ADD COLUMN "deleted_by" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN "updated_by" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN "edited_at" TIMESTAMP(3) NOT NULL DEFAULT timezone('UTC', now())::timestamp(3),
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "last_save_key" UUID,
  ADD COLUMN "created_key" UUID UNIQUE,
  ADD COLUMN "audited_at" TIMESTAMP(3);

-- The status is worked out from the columns now (brief §4 "State").
UPDATE "blog_posts" SET "first_published_at" = coalesce("first_published_at", "created_at")
  WHERE "status" = 'PUBLISHED';
UPDATE "blog_posts" SET "edited_at" = coalesce("first_published_at", "created_at");
UPDATE "blog_posts" SET "featured" = false WHERE "first_published_at" IS NULL;
-- A cover that isn't the design file's pattern can't stay (none exist).
UPDATE "blog_posts" SET "cover_key" = NULL
  WHERE "cover_key" IS NOT NULL AND "cover_key" !~ '^/Blog/[A-Za-z0-9_-]+\.(png|jpe?g|webp)$';

DROP INDEX IF EXISTS "blog_posts_status_published_at_idx";
ALTER TABLE "blog_posts" DROP COLUMN "status";
DROP TYPE "PostStatus";

-- Words, as the editor counts them: tokens holding a letter or a digit. The service counts and
-- stores them on every save; these give the backfill its numbers.
CREATE OR REPLACE FUNCTION app_blog_text(doc jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT coalesce(string_agg(t.value #>> '{}', ' '), '')
    FROM jsonb_path_query(coalesce(doc, '{}'::jsonb), 'strict $.** ? (@.type == "text").text') AS t(value)
  $$;

CREATE OR REPLACE FUNCTION app_blog_word_count(body text) RETURNS integer
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT count(*)::int
    FROM regexp_split_to_table(coalesce(body, ''), '\s+') AS w(token)
    WHERE w.token ~ '[[:alnum:]]'
  $$;

UPDATE "blog_posts" SET "word_count" = app_blog_word_count(app_blog_text("content"));

ALTER TABLE "blog_posts"
  ADD CONSTRAINT "blog_posts_title_length" CHECK ("title" IS NULL OR char_length("title") <= 120),
  ADD CONSTRAINT "blog_posts_excerpt_length" CHECK ("excerpt" IS NULL OR char_length("excerpt") <= 240),
  ADD CONSTRAINT "blog_posts_slug_ok" CHECK (
    "slug" IS NULL OR (
      "slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("slug") BETWEEN 3 AND 80
      AND "slug" NOT IN ('tag', 'tags', 'page', 'feed', 'rss', 'search', 'preview'))),
  ADD CONSTRAINT "blog_posts_content_ok" CHECK (
    jsonb_typeof("content") = 'object' AND "content"->>'type' = 'doc'
    AND octet_length("content"::text) <= 204800),
  ADD CONSTRAINT "blog_posts_word_count" CHECK ("word_count" BETWEEN 0 AND 5000),
  ADD CONSTRAINT "blog_posts_cover_key_ok" CHECK (
    "cover_key" IS NULL OR "cover_key" ~ '^/Blog/[A-Za-z0-9_-]+\.(png|jpe?g|webp)$'),
  ADD CONSTRAINT "blog_posts_one_cover" CHECK (NOT ("cover_upload_id" IS NOT NULL AND "cover_key" IS NOT NULL)),
  ADD CONSTRAINT "blog_posts_cover_alt" CHECK (
    ("cover_alt" IS NULL OR char_length("cover_alt") <= 190) AND NOT ("cover_decorative" AND "cover_alt" IS NOT NULL)),
  ADD CONSTRAINT "blog_posts_credit_lengths" CHECK (
    ("credit_author" IS NULL OR char_length("credit_author") <= 100)
    AND ("credit_title" IS NULL OR char_length("credit_title") <= 140)
    AND ("credit_author_url" IS NULL OR ("credit_author_url" ~ '^https://' AND char_length("credit_author_url") <= 2048))
    AND ("credit_original_url" IS NULL OR ("credit_original_url" ~ '^https://' AND char_length("credit_original_url") <= 2048))),
  ADD CONSTRAINT "blog_posts_search_lengths" CHECK (
    ("search_title" IS NULL OR char_length("search_title") <= 100)
    AND ("search_description" IS NULL OR char_length("search_description") <= 200)),
  ADD CONSTRAINT "blog_posts_schedule_pair" CHECK (("scheduled_for" IS NULL) = ("scheduled_by" IS NULL)),
  ADD CONSTRAINT "blog_posts_scheduled_draft" CHECK (
    "scheduled_for" IS NULL
    OR ("first_published_at" IS NULL AND "unpublished_at" IS NULL AND "deleted_at" IS NULL)),
  ADD CONSTRAINT "blog_posts_unpublished" CHECK (
    ("unpublished_at" IS NULL OR "first_published_at" IS NOT NULL)
    AND ("unpublished_at" IS NOT NULL OR ("unpublished_by" IS NULL AND "unpublished_reason" IS NULL))
    AND ("unpublished_reason" IS NULL OR char_length("unpublished_reason") <= 200)),
  ADD CONSTRAINT "blog_posts_deleted_draft" CHECK (
    ("deleted_at" IS NULL OR "first_published_at" IS NULL)
    AND ("deleted_at" IS NOT NULL OR "deleted_by" IS NULL)),
  -- A post that goes public, now or at its time, has its title, address and excerpt.
  ADD CONSTRAINT "blog_posts_public_complete" CHECK (
    ("first_published_at" IS NULL AND "scheduled_for" IS NULL)
    OR ("title" IS NOT NULL AND "slug" IS NOT NULL AND "excerpt" IS NOT NULL)),
  ADD CONSTRAINT "blog_posts_featured_public" CHECK (
    NOT "featured" OR ("first_published_at" IS NOT NULL AND "unpublished_at" IS NULL AND "deleted_at" IS NULL)),
  ADD CONSTRAINT "blog_posts_version" CHECK ("version" >= 1);

CREATE UNIQUE INDEX "blog_posts_one_featured" ON "blog_posts" ((true)) WHERE "featured";
CREATE INDEX "blog_posts_public_idx" ON "blog_posts" ("first_published_at" DESC) WHERE "deleted_at" IS NULL;
CREATE INDEX "blog_posts_edited_idx" ON "blog_posts" ("edited_at" DESC, "id" DESC);
CREATE INDEX "blog_posts_title_idx" ON "blog_posts" (lower(foodz_unaccent("title"))) WHERE "deleted_at" IS NULL;
CREATE INDEX "blog_posts_cover_upload_idx" ON "blog_posts" ("cover_upload_id") WHERE "cover_upload_id" IS NOT NULL;

-- Only a deleted draft that never went public can be removed for good (J1.3); the seed's clear
-- (as the owner) may remove its own rows.
CREATE OR REPLACE FUNCTION blog_posts_guard_delete() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF coalesce(current_setting('foodz.seed_clear', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  IF OLD.first_published_at IS NOT NULL OR OLD.deleted_at IS NULL THEN
    RAISE EXCEPTION 'blog posts that were published or are not deleted are kept'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER blog_posts_guard_delete BEFORE DELETE ON "blog_posts"
  FOR EACH ROW EXECUTE FUNCTION blog_posts_guard_delete();

-- A post's address locks once it has been public (redirects are cut, J9.2); the first
-- publication is never moved or cleared once set.
CREATE OR REPLACE FUNCTION blog_posts_guard_update() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.first_published_at IS NOT NULL THEN
    IF NEW.slug IS DISTINCT FROM OLD.slug THEN
      RAISE EXCEPTION 'a published post keeps its address' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.first_published_at IS DISTINCT FROM OLD.first_published_at THEN
      RAISE EXCEPTION 'the first publication is kept' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER blog_posts_guard_update BEFORE UPDATE ON "blog_posts"
  FOR EACH ROW EXECUTE FUNCTION blog_posts_guard_update();

-- ---------------------------------------------------------------- tags

ALTER TABLE "tags"
  ADD CONSTRAINT "tags_name_length" CHECK (char_length("name") BETWEEN 2 AND 24),
  ADD CONSTRAINT "tags_color" CHECK ("color" BETWEEN 1 AND 8),
  ADD CONSTRAINT "tags_slug_ok" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("slug") BETWEEN 2 AND 40);
CREATE UNIQUE INDEX "tags_name_ci_key" ON "tags" (lower("name"));

-- The blog has at most 30 tags (A150).
CREATE OR REPLACE FUNCTION tags_limit() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('blog:tags'));
  IF (SELECT count(*) FROM tags) >= 30 THEN
    RAISE EXCEPTION 'the blog has 30 tags' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tags_limit BEFORE INSERT ON "tags" FOR EACH ROW EXECUTE FUNCTION tags_limit();

-- ---------------------------------------------------------------- blog_post_tags

CREATE TABLE "blog_post_tags" (
  "post_id" UUID NOT NULL REFERENCES "blog_posts"("id") ON DELETE CASCADE,
  "tag_id" UUID NOT NULL REFERENCES "tags"("id") ON DELETE RESTRICT,
  "position" SMALLINT NOT NULL,
  CONSTRAINT "blog_post_tags_pkey" PRIMARY KEY ("post_id", "tag_id"),
  CONSTRAINT "blog_post_tags_position" CHECK ("position" BETWEEN 1 AND 5)
);
CREATE INDEX "blog_post_tags_tag_idx" ON "blog_post_tags" ("tag_id");

-- At most five tags on a post (A150.2).
CREATE OR REPLACE FUNCTION blog_post_tags_limit() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF (SELECT count(*) FROM blog_post_tags WHERE post_id = NEW.post_id) >= 5 THEN
    RAISE EXCEPTION 'posts can have up to 5 tags' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER blog_post_tags_limit BEFORE INSERT ON "blog_post_tags"
  FOR EACH ROW EXECUTE FUNCTION blog_post_tags_limit();

-- The implicit join kept no order; tags are numbered by name.
INSERT INTO "blog_post_tags" ("post_id", "tag_id", "position")
SELECT j."A", j."B", row_number() OVER (PARTITION BY j."A" ORDER BY t."name")::smallint
FROM "_BlogPostToTag" j JOIN "tags" t ON t."id" = j."B";
DROP TABLE "_BlogPostToTag";

-- ---------------------------------------------------------------- row-level security

-- Who writes the blog: CONTENT_EDITOR, a real ADMIN and the platform. The demo admin reads public
-- posts and writes nothing; everyone else reads the public views only.
CREATE OR REPLACE FUNCTION app_blog_staff() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT app_role() IN ('content_editor', 'system') OR (app_role() = 'admin' AND NOT app_is_demo()) $$;

ALTER TABLE "blog_posts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY blog_posts_read ON "blog_posts" FOR SELECT
  USING ((SELECT app_blog_staff())
    OR ((SELECT app_role()) = 'admin' AND (SELECT app_is_demo())
      AND deleted_at IS NULL AND unpublished_at IS NULL
      AND (first_published_at IS NOT NULL OR scheduled_for <= (SELECT app_now()))));
CREATE POLICY blog_posts_insert ON "blog_posts" FOR INSERT WITH CHECK ((SELECT app_blog_staff()));
CREATE POLICY blog_posts_update ON "blog_posts" FOR UPDATE
  USING ((SELECT app_blog_staff())) WITH CHECK ((SELECT app_blog_staff()));
CREATE POLICY blog_posts_delete ON "blog_posts" FOR DELETE USING ((SELECT app_blog_staff()));

ALTER TABLE "blog_post_tags" ENABLE ROW LEVEL SECURITY;
CREATE POLICY blog_post_tags_read ON "blog_post_tags" FOR SELECT
  USING ((SELECT app_blog_staff())
    OR ((SELECT app_role()) = 'admin' AND (SELECT app_is_demo())
      AND EXISTS (SELECT 1 FROM blog_posts p WHERE p.id = post_id)));
CREATE POLICY blog_post_tags_insert ON "blog_post_tags" FOR INSERT WITH CHECK ((SELECT app_blog_staff()));
CREATE POLICY blog_post_tags_update ON "blog_post_tags" FOR UPDATE
  USING ((SELECT app_blog_staff())) WITH CHECK ((SELECT app_blog_staff()));
CREATE POLICY blog_post_tags_delete ON "blog_post_tags" FOR DELETE USING ((SELECT app_blog_staff()));

ALTER TABLE "tags" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tags_read ON "tags" FOR SELECT
  USING ((SELECT app_blog_staff()) OR (SELECT app_role()) = 'admin');
CREATE POLICY tags_insert ON "tags" FOR INSERT WITH CHECK ((SELECT app_blog_staff()));
CREATE POLICY tags_update ON "tags" FOR UPDATE
  USING ((SELECT app_blog_staff())) WITH CHECK ((SELECT app_blog_staff()));
CREATE POLICY tags_delete ON "tags" FOR DELETE USING ((SELECT app_blog_staff()));

-- ---------------------------------------------------------------- public views

-- One row per post public by the database's clock: not deleted or unpublished, and published or
-- due. Display columns only: no staff id, no unpublish reason, no working fields.
CREATE VIEW blog_public_posts WITH (security_barrier = true) AS
SELECT
  p.id,
  p.slug,
  p.title,
  p.excerpt,
  p.content,
  p.word_count,
  u.key AS cover_upload_key,
  u.width AS cover_width,
  u.height AS cover_height,
  p.cover_key,
  p.cover_alt,
  p.cover_decorative,
  p.credit_source::text AS credit_source,
  p.credit_author,
  p.credit_author_url,
  p.credit_original_url,
  p.credit_title,
  p.credit_license::text AS credit_license,
  p.search_title,
  p.search_description,
  coalesce(p.first_published_at, p.scheduled_for) AS public_from,
  p.edited_at,
  p.featured,
  ARRAY(SELECT bt.tag_id FROM blog_post_tags bt WHERE bt.post_id = p.id ORDER BY bt.position) AS tag_ids
FROM blog_posts p
-- A cover only when it is a ready blog cover in the public bucket, whatever the row points at.
LEFT JOIN uploads u ON u.id = p.cover_upload_id AND u.status = 'READY'
  AND u.purpose = 'BLOG_COVER' AND u.bucket = 'PUBLIC'
WHERE p.deleted_at IS NULL AND p.unpublished_at IS NULL
  AND p.slug IS NOT NULL AND p.title IS NOT NULL
  AND (p.first_published_at IS NOT NULL OR p.scheduled_for <= app_now());

-- Tags with at least one public post (S2.4).
CREATE VIEW blog_public_tags WITH (security_barrier = true) AS
SELECT t.id, t.name, t.slug, t.color, count(*)::int AS post_count
FROM tags t
JOIN blog_post_tags bt ON bt.tag_id = t.id
JOIN blog_public_posts pp ON pp.id = bt.post_id
GROUP BY t.id, t.name, t.slug, t.color;

-- ---------------------------------------------------------------- grants (three roles)

REVOKE ALL ON FUNCTION app_blog_text(jsonb), app_blog_word_count(text), app_blog_staff(),
  blog_posts_guard_delete(), blog_posts_guard_update(), tags_limit(), blog_post_tags_limit() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_blog_text(jsonb), app_blog_word_count(text), app_blog_staff() TO foodz_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "blog_posts", "blog_post_tags", "tags" TO foodz_app;
    REVOKE TRUNCATE ON "blog_posts", "blog_post_tags", "tags" FROM foodz_app;
    REVOKE ALL ON blog_public_posts, blog_public_tags FROM foodz_app;
    GRANT SELECT ON blog_public_posts, blog_public_tags TO foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON "blog_posts", "blog_post_tags", "tags", blog_public_posts, blog_public_tags FROM foodz_readonly;
  END IF;
END
$$;
