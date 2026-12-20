-- F19 (F13 F3): a scheduled post whose time has come is public through blog_public_posts before
-- any service write settles it, so the database guards treat it as public too: its address
-- stays, and its schedule gives way only to the first publication it became, so it can't be
-- cleared, deleted and then removed by a write that skips the service.

CREATE OR REPLACE FUNCTION blog_posts_guard_delete() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF coalesce(current_setting('foodz.seed_clear', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  IF OLD.first_published_at IS NOT NULL OR coalesce(OLD.scheduled_for <= app_now(), false)
    OR OLD.deleted_at IS NULL THEN
    RAISE EXCEPTION 'blog posts that were published or are not deleted are kept'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END
$$;

CREATE OR REPLACE FUNCTION blog_posts_guard_update() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  due boolean := OLD.first_published_at IS NULL AND coalesce(OLD.scheduled_for <= app_now(), false);
BEGIN
  IF (OLD.first_published_at IS NOT NULL OR due) AND NEW.slug IS DISTINCT FROM OLD.slug THEN
    RAISE EXCEPTION 'a published post keeps its address' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.first_published_at IS NOT NULL
    AND NEW.first_published_at IS DISTINCT FROM OLD.first_published_at THEN
    RAISE EXCEPTION 'the first publication is kept' USING ERRCODE = 'check_violation';
  END IF;
  IF due AND NEW.first_published_at IS NULL
    AND NEW.scheduled_for IS DISTINCT FROM OLD.scheduled_for THEN
    RAISE EXCEPTION 'posts that went public at their time are kept'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
