-- F12.5 (§17, §18.9): the campaign writer's dish and link checks follow the one "on the menu" rule.
-- The body is F12's writer as the security fixes left it (renamed to app_write_campaign there and
-- wrapped by app_save_campaign), with two changes only:
--   1. a newly featured dish must be on the menu; a dish already featured may stay while hidden;
--   2. a button to /menu/<slug> names the current or an old address of a dish on the menu or
--      hidden, never a draft's.

CREATE OR REPLACE FUNCTION app_write_campaign(p jsonb) RETURNS jsonb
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

  -- Dishes exist and have a slug the menu routes accept. A newly featured dish is on the menu; one
  -- already featured may stay while it is hidden (F12.5 §18.9).
  IF EXISTS (SELECT 1 FROM unnest(new_dishes) d WHERE NOT EXISTS (SELECT 1 FROM menu_items m WHERE m.id = d
    AND (m.on_menu OR (m.published_at IS NOT NULL AND d = ANY (old_dishes))))) THEN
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
      -- The current or an old address of a dish on the menu or hidden; never a draft's (F12.5 §18.9).
      ELSIF NOT EXISTS (SELECT 1 FROM menu_items m WHERE m.slug = href_slug AND m.published_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM menu_item_old_slugs o JOIN menu_items m ON m.id = o.menu_item_id
          WHERE o.slug = href_slug AND m.published_at IS NOT NULL) THEN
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


REVOKE ALL ON FUNCTION app_write_campaign(jsonb) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    REVOKE ALL ON FUNCTION app_write_campaign(jsonb) FROM foodz_app;
  END IF;
END
$$;
