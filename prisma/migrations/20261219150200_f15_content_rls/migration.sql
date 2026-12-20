-- F15: row-level security and grants for site content (C §16.2). The tables answer staff only;
-- everyone else reads content_public_items and content_public_versions. foodz_app keeps SELECT
-- and loses every write on content_pages, content_versions and site_settings: each write goes
-- through the definer functions of the previous file.

ALTER TABLE "content_pages" ENABLE ROW LEVEL SECURITY;
CREATE POLICY content_pages_read ON "content_pages" FOR SELECT
  USING ((SELECT app_role()) = 'system'
    OR ((SELECT app_role()) IN ('content_editor', 'admin') AND NOT (SELECT app_is_demo())));

-- Every version was public once and holds no note, so the demo admin reads them too.
ALTER TABLE "content_versions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY content_versions_read ON "content_versions" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'content_editor', 'admin'));

REVOKE ALL ON FUNCTION app_doc_words(jsonb), app_content_writer(), app_content_copy_problem(text, jsonb),
  app_content_differs(content_pages), app_content_stale(content_pages),
  app_content_save(text, integer, text, jsonb, text, text),
  app_content_publish(text, integer, integer, uuid, integer, jsonb),
  app_content_discard(text, integer), app_content_restore(text, integer, integer),
  app_content_attach_picture(integer, uuid), app_content_item_states(),
  content_history_immutable(), content_version_rules(), content_pages_guard() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_content_writer(), app_content_copy_problem(text, jsonb),
      app_content_save(text, integer, text, jsonb, text, text),
      app_content_publish(text, integer, integer, uuid, integer, jsonb),
      app_content_discard(text, integer), app_content_restore(text, integer, integer),
      app_content_attach_picture(integer, uuid), app_content_item_states() TO foodz_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "content_pages", "content_versions", "site_settings" FROM foodz_app;
    GRANT SELECT ON "content_pages", "content_versions", "site_settings" TO foodz_app;
    REVOKE ALL ON content_public_items, content_public_versions FROM foodz_app;
    GRANT SELECT ON content_public_items, content_public_versions TO foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON "content_pages", content_public_items, content_public_versions FROM foodz_readonly;
  END IF;
END
$$;
