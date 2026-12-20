-- F14 security review fixes (docs/features/F14/security.md L2, L3, L4). Policies and one
-- function only; no table changes.

-- ---------------------------------------------------------------- L2: the demo admin's side tables

-- The review side tables follow the review, and the demo admin reads only sample and DEMO rows
-- there: a real customer's report note or a hide note never reaches a shared demo login.
CREATE OR REPLACE FUNCTION app_review_staff_readable(target uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT app_role() IN ('system', 'support', 'admin')
    AND EXISTS (SELECT 1 FROM reviews r WHERE r.id = target
      AND (NOT app_is_demo() OR r.is_sample OR r.pool = 'DEMO')) $$;

-- ---------------------------------------------------------------- L3: Try again keeps the workflow

-- A failed reply is sent again only on an open message, not in Spam, by its holder (or anyone
-- when nobody holds it), as a new reply would be.
CREATE OR REPLACE FUNCTION app_contact_reply_retry(reply uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r contact_replies%ROWTYPE;
  m contact_messages%ROWTYPE;
  s contact_message_staff%ROWTYPE;
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  SELECT * INTO r FROM contact_replies WHERE id = reply;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  SELECT * INTO m FROM contact_messages WHERE id = r.message_id FOR UPDATE;
  IF m.pool <> 'REAL' THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  SELECT * INTO s FROM contact_message_staff WHERE message_id = m.id FOR UPDATE;
  SELECT * INTO r FROM contact_replies WHERE id = reply FOR UPDATE;
  IF m.status = 'SPAM' THEN RETURN jsonb_build_object('outcome', 'spam'); END IF;
  IF m.status = 'CLOSED' THEN RETURN jsonb_build_object('outcome', 'closed'); END IF;
  IF s.holder_id IS NOT NULL AND s.holder_id <> app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'not-holder', 'holder', s.holder_name);
  END IF;
  IF r.state <> 'FAILED' THEN RETURN jsonb_build_object('outcome', 'invalid-state'); END IF;
  IF m.version <> expected THEN RETURN app_contact_stale(m.id, m.version); END IF;
  UPDATE contact_replies SET state = 'QUEUED', send_after = app_now(), undo_until = NULL,
    attempts = 0, failed_at = NULL, last_error = NULL WHERE id = reply;
  UPDATE contact_message_staff SET failed_reply_id = NULL WHERE message_id = m.id AND failed_reply_id = reply;
  UPDATE contact_messages SET version = version + 1, last_activity_at = app_now() WHERE id = m.id;
  PERFORM app_contact_event(m.id, 'reply-queued', m.version + 1,
    jsonb_build_object('replyId', reply, 'then', r.then_step, 'retry', true));
  RETURN jsonb_build_object('outcome', 'ok', 'version', m.version + 1, 'messageId', m.id,
    'sendAfter', app_iso(app_now()));
END
$$;

-- ---------------------------------------------------------------- L4: new reviews carry no dates

-- A review written past the service can't preset a publish date (it would sort first for good)
-- or look edited.
DROP POLICY reviews_insert ON "reviews";
CREATE POLICY reviews_insert ON "reviews" FOR INSERT
  WITH CHECK (
    app_role() = 'system' OR (
      user_id = app_user_id() AND app_role() IN ('customer', 'partner')
      AND pool = CASE WHEN app_is_demo() THEN 'DEMO' ELSE 'REAL' END
      AND status = 'PUBLISHED' AND excluded_reason IS NULL AND moderated_by IS NULL
      AND share_state = 'PRIVATE' AND share_version = 0 AND NOT is_sample
      AND first_published_at IS NULL AND published_at IS NULL AND shared_at IS NULL
      AND withdrawn_at IS NULL AND words_changed_at IS NULL
      AND app_rating_open(order_id) AND app_order_has_dish(order_id, menu_item_id)
    )
  );
