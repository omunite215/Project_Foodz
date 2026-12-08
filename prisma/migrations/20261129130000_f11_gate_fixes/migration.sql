-- F11 security gate fixes for functions earlier migrations own (S2, S6).

-- S2: a user's role changes only as the table owner: the definer functions (F6's partner approval,
-- F11's app_change_role), migrations and the seed. Every other writer is refused, the auth
-- library's context-free writes and the platform's own context included; sign-up sets the role
-- on INSERT, which this trigger doesn't cover.
CREATE OR REPLACE FUNCTION users_guard_role() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public
  AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
    AND NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'MEMBER') THEN
    RAISE EXCEPTION 'permission denied: a role changes only through its own step'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

-- S6 (X4.1): the courier's own rating summary and snapshot leave out ratings whose author is
-- banned, like the public averages. F9's body otherwise unchanged.
CREATE OR REPLACE FUNCTION app_my_rating_summary(before timestamp(3), tags_since timestamp(3)) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_partner_id();
  p record;
  snap partner_rating_snapshots%ROWTYPE;
  cut timestamp(3) := least(before, app_now());
  fresh integer;
  n integer;
  s bigint;
  in_window integer;
  tag_counts jsonb := '[]'::jsonb;
BEGIN
  IF me IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT dp.rating_base_avg, dp.rating_base_count, CASE WHEN u.is_demo THEN 'DEMO' ELSE 'REAL' END AS pool
    INTO p
  FROM delivery_partners dp JOIN users u ON u.id = dp.user_id WHERE dp.id = me;
  INSERT INTO partner_rating_snapshots (partner_id, rating_count, rating_avg)
  VALUES (me, p.rating_base_count,
    CASE WHEN p.rating_base_count > 0 THEN p.rating_base_avg::double precision END)
  ON CONFLICT (partner_id) DO NOTHING;
  SELECT * INTO snap FROM partner_rating_snapshots WHERE partner_id = me FOR UPDATE;

  SELECT count(*) INTO fresh
  FROM partner_ratings
  WHERE partner_id = me AND status = 'PUBLISHED' AND NOT author_banned AND pool = p.pool AND created_at < cut
    AND (snap.published_through IS NULL OR created_at >= snap.published_through);
  IF fresh >= 5 THEN
    SELECT count(*), coalesce(sum(rating), 0) INTO n, s
    FROM partner_ratings
    WHERE partner_id = me AND status = 'PUBLISHED' AND NOT author_banned AND pool = p.pool AND created_at < cut;
    SELECT count(*) INTO in_window
    FROM partner_ratings
    WHERE partner_id = me AND status = 'PUBLISHED' AND NOT author_banned AND pool = p.pool
      AND created_at >= tags_since AND created_at < cut;
    IF in_window >= 5 THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object('tag', t.tag, 'count', t.c) ORDER BY t.c DESC, t.tag), '[]'::jsonb)
        INTO tag_counts
      FROM (
        SELECT x.tag, count(*)::int AS c
        FROM partner_ratings r CROSS JOIN LATERAL unnest(r.tags) AS x(tag)
        WHERE r.partner_id = me AND r.status = 'PUBLISHED' AND NOT r.author_banned AND r.pool = p.pool
          AND r.created_at >= tags_since AND r.created_at < cut
        GROUP BY x.tag
      ) t;
    END IF;
    UPDATE partner_rating_snapshots
    SET published_through = cut, published_at = app_now(),
        rating_count = p.rating_base_count + n,
        rating_avg = CASE WHEN p.rating_base_count + n = 0 THEN NULL
          ELSE ((p.rating_base_avg * p.rating_base_count + s) / (p.rating_base_count + n))::double precision END,
        tags_shown = in_window >= 5,
        tags = tag_counts
    WHERE partner_id = me
    RETURNING * INTO snap;
  END IF;
  RETURN jsonb_build_object(
    'count', snap.rating_count,
    'average', snap.rating_avg,
    'tagsShown', snap.tags_shown,
    'tags', snap.tags,
    'through', coalesce(snap.published_through, cut));
END
$$;

