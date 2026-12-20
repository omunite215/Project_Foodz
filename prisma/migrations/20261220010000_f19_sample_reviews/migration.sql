-- F19 1.4: a review written by a sample account is sample data, like the seed's, so the demo
-- admin sees it in /admin/reviews once it is shared. Sample accounts exist on local and CI
-- databases only (the seed refuses any other), so nothing changes on a deployment. The database
-- sets the mark from the author; a writer can't send it.

CREATE OR REPLACE FUNCTION app_user_is_sample(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT coalesce((SELECT u.is_sample FROM users u WHERE u.id = target), false) $$;

REVOKE ALL ON FUNCTION app_user_is_sample(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_user_is_sample(uuid) TO foodz_app;
  END IF;
END
$$;

-- Before the insert policy is checked: the seed's own marks stay, every other row takes its
-- author's. F9's column guard already stops an author changing the mark afterwards.
CREATE OR REPLACE FUNCTION reviews_mark_sample() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  NEW.is_sample := NEW.is_sample OR app_user_is_sample(NEW.user_id);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION reviews_mark_sample() FROM PUBLIC;

CREATE TRIGGER reviews_mark_sample BEFORE INSERT ON "reviews"
  FOR EACH ROW EXECUTE FUNCTION reviews_mark_sample();

-- F14's insert policy as fixed (L4), with the mark following the author instead of always off.
DROP POLICY reviews_insert ON "reviews";
CREATE POLICY reviews_insert ON "reviews" FOR INSERT
  WITH CHECK (
    app_role() = 'system' OR (
      user_id = app_user_id() AND app_role() IN ('customer', 'partner')
      AND pool = CASE WHEN app_is_demo() THEN 'DEMO' ELSE 'REAL' END
      AND status = 'PUBLISHED' AND excluded_reason IS NULL AND moderated_by IS NULL
      AND share_state = 'PRIVATE' AND share_version = 0
      AND is_sample = app_user_is_sample(user_id)
      AND first_published_at IS NULL AND published_at IS NULL AND shared_at IS NULL
      AND withdrawn_at IS NULL AND words_changed_at IS NULL
      AND app_rating_open(order_id) AND app_order_has_dish(order_id, menu_item_id)
    )
  );
