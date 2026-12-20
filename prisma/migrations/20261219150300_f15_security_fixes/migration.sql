-- F15 security review fixes (docs/features/F15/security.md): the store settings a publish writes
-- must say what the published version says, the demo admin's list carries no draft title, and
-- the inbox names the newest of two steps one write records.

-- ---------------------------------------------------------------- publish: settings follow the copy

-- As before, plus: every value written to site_settings must be the working copy's own value (the
-- phone as its E.164 form), so the live store settings never differ from the version history.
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
    IF settings ->> 'contactEmail' IS DISTINCT FROM lower(btrim(p.working_copy ->> 'email'))
      OR settings ->> 'contactLine' IS DISTINCT FROM p.working_copy ->> 'contactLine'
      OR settings ->> 'footerLine' IS DISTINCT FROM p.working_copy ->> 'footerLine'
      OR nullif(settings ->> 'hoursNote', '') IS DISTINCT FROM nullif(p.working_copy ->> 'hoursNote', '')
      -- The ten national digits of the E.164 number appear in the phone as staff typed it.
      OR coalesce(strpos(regexp_replace(coalesce(p.working_copy ->> 'phone', ''), '[^0-9]', '', 'g'),
        substr(settings ->> 'contactPhone', 3)), 0) = 0 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'settings');
    END IF;
  ELSIF item = 'search-and-sharing' THEN
    IF settings IS NULL OR char_length(settings ->> 'seoTitle') NOT BETWEEN 10 AND 60
      OR char_length(settings ->> 'seoDescription') NOT BETWEEN 50 AND 160 THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'settings');
    END IF;
    IF settings ->> 'seoTitle' IS DISTINCT FROM p.working_copy ->> 'homeTitle'
      OR settings ->> 'seoDescription' IS DISTINCT FROM p.working_copy ->> 'description'
      OR nullif(settings ->> 'sharingUploadId', '') IS DISTINCT FROM p.working_copy #>> '{picture,uploadId}'
      OR nullif(settings ->> 'sharingAlt', '') IS DISTINCT FROM nullif(p.working_copy #>> '{picture,alt}', '')
      OR coalesce(settings -> 'sharingCredit', 'null'::jsonb)
        IS DISTINCT FROM coalesce(p.working_copy #> '{picture,credit}', 'null'::jsonb) THEN
      RETURN jsonb_build_object('outcome', 'invalid', 'problem', 'settings');
    END IF;
    upload := nullif(settings ->> 'sharingUploadId', '')::uuid;
    IF upload IS NOT NULL AND NOT EXISTS (SELECT 1 FROM uploads u WHERE u.id = upload
      AND u.status = 'READY' AND u.purpose = 'SITE_IMAGE' AND u.bucket = 'PUBLIC') THEN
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

-- ---------------------------------------------------------------- the demo admin's list

-- The live title only: an item with no live version has no title here, so a draft title never
-- reaches the shared demo login.
CREATE OR REPLACE FUNCTION app_content_item_states()
  RETURNS TABLE (slug text, kind text, title text, has_live boolean, has_changes boolean,
    live_version integer, published_at timestamp(3), updated_at timestamp(3))
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT p.slug, p.kind, v.title, v.id IS NOT NULL, p.has_changes, v.version,
      v.published_at, p.updated_at
    FROM content_pages p
    LEFT JOIN content_versions v ON v.id = p.published_version_id
    WHERE app_role() IN ('content_editor', 'admin', 'system')
  $$;

-- ---------------------------------------------------------------- the inbox's newest step

-- One write can record two steps at the same instant ("taken" then "closed"). Random ids broke
-- the tie, so STALE_VERSION and the history named either one; the insert order now decides.
ALTER TABLE "contact_events" ADD COLUMN "seq" BIGSERIAL NOT NULL;
DROP INDEX IF EXISTS "contact_events_message_idx";
CREATE INDEX "contact_events_message_idx" ON "contact_events" ("message_id", "created_at" DESC, "seq" DESC);

CREATE OR REPLACE FUNCTION app_contact_stale(target uuid, current_version integer) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'stale', 'latestVersion', current_version,
      'step', e.kind, 'by', e.actor_name, 'at', app_iso(e.created_at))
    FROM contact_events e WHERE e.message_id = target
    ORDER BY e.created_at DESC, e.seq DESC LIMIT 1
  $$;

-- Rows are written by the definer functions only, as before.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    REVOKE ALL ON SEQUENCE "contact_events_seq_seq" FROM foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON SEQUENCE "contact_events_seq_seq" FROM foodz_readonly;
  END IF;
END
$$;
