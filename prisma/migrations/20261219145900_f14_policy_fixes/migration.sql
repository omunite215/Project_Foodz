-- F14 security review fixes (docs/features/F14/security.md L2, L3, L4). Policies and one
-- function only; no table changes.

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
