-- F14: the contact form, the staff inbox and review moderation (brief §4). Every write to a
-- contact table, and every write to the share columns of `reviews`, is a SECURITY DEFINER
-- function that checks the caller's role, the demo flag, the pool, the version it expects and
-- the idempotency key under row locks. foodz_app keeps SELECT only on the contact tables and the
-- review side tables; foodz_readonly gets nothing. (Trimmed from the contract: no answer links or
-- tokens, no needs-admin, no order or case links, no retention, no spam marks or matching.)

-- ---------------------------------------------------------------- contact_messages

ALTER TABLE "contact_messages" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "contact_messages" ALTER COLUMN "status" TYPE text USING (
  CASE "status"::text WHEN 'READ' THEN 'OPEN' WHEN 'ARCHIVED' THEN 'CLOSED' ELSE 'NEW' END);
DROP INDEX IF EXISTS "contact_messages_status_created_at_idx";
DROP TYPE "MessageStatus";

CREATE SEQUENCE "contact_message_number_seq" START 2008;

ALTER TABLE "contact_messages"
  ADD COLUMN "number" BIGINT,
  ADD COLUMN "topic" TEXT NOT NULL DEFAULT 'other',
  ADD COLUMN "phone_e164" TEXT,
  ADD COLUMN "order_ref" TEXT,
  ADD COLUMN "user_id" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN "pool" TEXT NOT NULL DEFAULT 'REAL',
  ADD COLUMN "is_sample" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "outcome" TEXT,
  ADD COLUMN "urgent" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "clock_started_at" TIMESTAMP(3),
  ADD COLUMN "due_minutes" INTEGER,
  ADD COLUMN "amber_minutes" INTEGER,
  ADD COLUMN "due_at" TIMESTAMP(3),
  ADD COLUMN "no_clock" TEXT,
  ADD COLUMN "network_hash" TEXT,
  ADD COLUMN "received_at" TIMESTAMP(3),
  ADD COLUMN "last_activity_at" TIMESTAMP(3),
  ADD COLUMN "closed_at" TIMESTAMP(3),
  ADD COLUMN "spam_at" TIMESTAMP(3),
  ADD COLUMN "reply_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "note_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "idempotency_key" UUID,
  ADD COLUMN "updated_at" TIMESTAMP(3);

-- §1.13: any rows written before F14 (the app never wrote any) get numbers in arrival order.
UPDATE "contact_messages" m SET
  "number" = n.num,
  "email" = lower(m."email"),
  "received_at" = m."created_at",
  "last_activity_at" = m."created_at",
  "updated_at" = m."created_at",
  "outcome" = CASE WHEN m."status" = 'CLOSED' THEN 'no-answer-needed' END,
  "closed_at" = CASE WHEN m."status" = 'CLOSED' THEN m."created_at" END,
  "no_clock" = CASE WHEN m."status" = 'CLOSED' THEN 'closed' END,
  "due_at" = CASE WHEN m."status" <> 'CLOSED' THEN m."created_at" + interval '8 hours' END,
  "due_minutes" = 480,
  "amber_minutes" = 120,
  "clock_started_at" = m."created_at"
FROM (
  SELECT "id", nextval('contact_message_number_seq') AS num
  FROM (SELECT "id" FROM "contact_messages" ORDER BY "created_at", "id") ordered
) n
WHERE n."id" = m."id";

ALTER TABLE "contact_messages"
  ALTER COLUMN "number" SET DEFAULT nextval('contact_message_number_seq'),
  ALTER COLUMN "number" SET NOT NULL,
  ALTER COLUMN "received_at" SET NOT NULL,
  ALTER COLUMN "received_at" SET DEFAULT CURRENT_TIMESTAMP,
  ALTER COLUMN "last_activity_at" SET NOT NULL,
  ALTER COLUMN "last_activity_at" SET DEFAULT CURRENT_TIMESTAMP,
  ALTER COLUMN "updated_at" SET NOT NULL,
  ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP,
  ALTER COLUMN "status" SET DEFAULT 'NEW',
  ALTER COLUMN "topic" DROP DEFAULT;
ALTER SEQUENCE "contact_message_number_seq" OWNED BY "contact_messages"."number";

ALTER TABLE "contact_messages"
  ADD CONSTRAINT "contact_messages_number_key" UNIQUE ("number"),
  ADD CONSTRAINT "contact_messages_idempotency_key_key" UNIQUE ("idempotency_key"),
  ADD CONSTRAINT "contact_messages_status" CHECK ("status" IN ('NEW', 'OPEN', 'WAITING', 'CLOSED', 'SPAM')),
  ADD CONSTRAINT "contact_messages_topic" CHECK ("topic" IN
    ('order', 'allergies', 'catering', 'account', 'delivering', 'feedback', 'other')),
  ADD CONSTRAINT "contact_messages_outcome" CHECK ("outcome" IS NULL OR "outcome" IN
    ('answered', 'no-answer', 'no-answer-needed', 'case', 'duplicate')),
  ADD CONSTRAINT "contact_messages_closed" CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL AND "outcome" IS NOT NULL)),
  ADD CONSTRAINT "contact_messages_spam" CHECK (("status" = 'SPAM') = ("spam_at" IS NOT NULL)),
  ADD CONSTRAINT "contact_messages_pool" CHECK ("pool" IN ('REAL', 'DEMO')),
  ADD CONSTRAINT "contact_messages_sample" CHECK ("pool" = 'REAL' OR NOT "is_sample"),
  ADD CONSTRAINT "contact_messages_no_clock" CHECK ("no_clock" IS NULL OR "no_clock" IN
    ('possible-spam', 'same-text', 'waiting', 'closed', 'spam')),
  ADD CONSTRAINT "contact_messages_email" CHECK ("email" = lower("email") AND char_length("email") <= 254),
  ADD CONSTRAINT "contact_messages_name" CHECK (char_length("name") BETWEEN 1 AND 80),
  ADD CONSTRAINT "contact_messages_message" CHECK (char_length("message") BETWEEN 20 AND 2000),
  ADD CONSTRAINT "contact_messages_phone" CHECK ("phone" IS NULL OR char_length("phone") <= 40),
  ADD CONSTRAINT "contact_messages_order_ref" CHECK ("order_ref" IS NULL OR "order_ref" ~ '^[A-Z0-9]{3,10}$'),
  ADD CONSTRAINT "contact_messages_replies" CHECK ("reply_count" BETWEEN 0 AND 20);

-- The sender's words, searchable (A166.1): number, name, address, order reference and message.
ALTER TABLE "contact_messages" ADD COLUMN "search" tsvector GENERATED ALWAYS AS (
  to_tsvector('simple', foodz_unaccent(lower(
    "number"::text || ' ' || coalesce("name", '') || ' ' || coalesce("email", '') || ' '
    || coalesce(split_part("email", '@', 1), '') || ' ' || coalesce("order_ref", '') || ' '
    || coalesce("phone_e164", '') || ' ' || coalesce("message", ''))))
) STORED;

CREATE INDEX "contact_messages_search_idx" ON "contact_messages" USING GIN ("search");
CREATE INDEX "contact_messages_open_idx" ON "contact_messages"
  ("pool", "status", "urgent" DESC, "due_at" NULLS LAST, "received_at");
CREATE INDEX "contact_messages_closed_idx" ON "contact_messages" ("pool", "status", "closed_at");
CREATE INDEX "contact_messages_email_idx" ON "contact_messages" ("email", "received_at");
CREATE INDEX "contact_messages_network_idx" ON "contact_messages" ("network_hash", "received_at")
  WHERE "network_hash" IS NOT NULL;
CREATE INDEX "contact_messages_user_idx" ON "contact_messages" ("user_id") WHERE "user_id" IS NOT NULL;
CREATE INDEX "contact_messages_sample_idx" ON "contact_messages" ("is_sample") WHERE "is_sample";

-- §1.2's moves, for every writer, the owner included (the seed may clear).
CREATE OR REPLACE FUNCTION contact_move_allowed(from_status text, to_status text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT from_status = to_status OR (from_status, to_status) IN (
      ('NEW', 'OPEN'), ('NEW', 'WAITING'), ('OPEN', 'WAITING'), ('WAITING', 'OPEN'),
      ('NEW', 'CLOSED'), ('OPEN', 'CLOSED'), ('WAITING', 'CLOSED'), ('CLOSED', 'OPEN'),
      ('NEW', 'SPAM'), ('OPEN', 'SPAM'), ('WAITING', 'SPAM'), ('SPAM', 'OPEN'))
  $$;

CREATE OR REPLACE FUNCTION contact_messages_status_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  IF coalesce(current_setting('foodz.seed_clear', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF NOT contact_move_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'permission denied: a message may not move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id <> OLD.id OR NEW.number <> OLD.number OR NEW.received_at <> OLD.received_at
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.message IS DISTINCT FROM OLD.message OR NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'permission denied: what the sender sent never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.updated_at := app_now();
  RETURN NEW;
END
$$;
CREATE TRIGGER contact_messages_status_guard BEFORE UPDATE ON "contact_messages"
  FOR EACH ROW EXECUTE FUNCTION contact_messages_status_guard();

CREATE OR REPLACE FUNCTION contact_history_immutable() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  IF coalesce(current_setting('foodz.seed_clear', true), '') = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  RAISE EXCEPTION 'permission denied: this history is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;

-- ---------------------------------------------------------------- contact side tables

-- §1.3 (trimmed): who holds the message. Staff only.
CREATE TABLE "contact_message_staff" (
  "message_id" UUID PRIMARY KEY REFERENCES "contact_messages"("id") ON DELETE CASCADE,
  "holder_id" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "holder_name" TEXT,
  "held_since" TIMESTAMP(3),
  "holder_active_at" TIMESTAMP(3),
  "closed_by" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "closed_by_name" TEXT,
  "failed_reply_id" UUID,
  CONSTRAINT "contact_message_staff_holder" CHECK ("holder_id" IS NULL OR ("held_since" IS NOT NULL AND "holder_name" IS NOT NULL))
);
CREATE INDEX "contact_message_staff_holder_idx" ON "contact_message_staff" ("holder_id") WHERE "holder_id" IS NOT NULL;

-- §1.5 (trimmed): replies, with the staff member inline.
CREATE TABLE "contact_replies" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "message_id" UUID NOT NULL REFERENCES "contact_messages"("id") ON DELETE CASCADE,
  "body" TEXT,
  "state" TEXT NOT NULL DEFAULT 'QUEUED',
  "then_step" TEXT NOT NULL,
  "send_after" TIMESTAMP(3) NOT NULL,
  "undo_until" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "claimed_at" TIMESTAMP(3),
  "sent_at" TIMESTAMP(3),
  "failed_at" TIMESTAMP(3),
  "provider_message_id" TEXT,
  "last_error" TEXT,
  "staff_id" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "staff_name" TEXT NOT NULL,
  "staff_role" TEXT NOT NULL,
  "idempotency_key" UUID NOT NULL UNIQUE,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_replies_state" CHECK ("state" IN ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'UNDONE')),
  CONSTRAINT "contact_replies_then" CHECK ("then_step" IN ('keep', 'close', 'wait')),
  CONSTRAINT "contact_replies_body" CHECK ("body" IS NULL OR char_length("body") BETWEEN 10 AND 2000),
  CONSTRAINT "contact_replies_sent" CHECK (("state" = 'SENT') = ("sent_at" IS NOT NULL)),
  CONSTRAINT "contact_replies_undone" CHECK (("state" = 'UNDONE') = ("body" IS NULL))
);
CREATE INDEX "contact_replies_message_idx" ON "contact_replies" ("message_id", "created_at");
CREATE INDEX "contact_replies_pending_idx" ON "contact_replies" ("state", "send_after")
  WHERE "state" IN ('QUEUED', 'SENDING');

CREATE OR REPLACE FUNCTION contact_replies_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  IF coalesce(current_setting('foodz.seed_clear', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.message_id <> OLD.message_id OR NEW.then_step <> OLD.then_step
    OR (NEW.body IS DISTINCT FROM OLD.body AND NOT (NEW.state = 'UNDONE' AND NEW.body IS NULL)) THEN
    RAISE EXCEPTION 'permission denied: a reply never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.state <> OLD.state AND (OLD.state, NEW.state) NOT IN (
    ('QUEUED', 'SENDING'), ('QUEUED', 'UNDONE'), ('QUEUED', 'FAILED'), ('SENDING', 'SENT'),
    ('SENDING', 'FAILED'), ('SENDING', 'QUEUED'), ('FAILED', 'QUEUED')) THEN
    RAISE EXCEPTION 'permission denied: a reply may not move from % to %', OLD.state, NEW.state
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER contact_replies_guard BEFORE UPDATE ON "contact_replies"
  FOR EACH ROW EXECUTE FUNCTION contact_replies_guard();
CREATE TRIGGER contact_replies_no_delete BEFORE DELETE ON "contact_replies"
  FOR EACH ROW EXECUTE FUNCTION contact_history_immutable();

-- §1.7: staff notes, insert-only.
CREATE TABLE "contact_notes" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "message_id" UUID NOT NULL REFERENCES "contact_messages"("id") ON DELETE CASCADE,
  "staff_id" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "staff_name" TEXT NOT NULL,
  "staff_role" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "idempotency_key" UUID NOT NULL UNIQUE,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_notes_body" CHECK (char_length("body") BETWEEN 1 AND 500)
);
CREATE INDEX "contact_notes_message_idx" ON "contact_notes" ("message_id", "created_at");
CREATE TRIGGER contact_notes_immutable BEFORE UPDATE OR DELETE ON "contact_notes"
  FOR EACH ROW EXECUTE FUNCTION contact_history_immutable();

-- §1.8: the history. Ids, numbers, codes and instants only: never a sender's words or address.
CREATE TABLE "contact_events" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "message_id" UUID NOT NULL REFERENCES "contact_messages"("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" UUID,
  "actor_name" TEXT,
  "actor_role" TEXT,
  "data" JSONB NOT NULL DEFAULT '{}',
  "version_after" INTEGER NOT NULL,
  "idempotency_key" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_events_actor" CHECK ("actor_kind" IN ('staff', 'sender', 'system', 'seed'))
);
CREATE INDEX "contact_events_message_idx" ON "contact_events" ("message_id", "created_at" DESC, "id");
CREATE UNIQUE INDEX "contact_events_key" ON "contact_events" ("idempotency_key", "kind")
  WHERE "idempotency_key" IS NOT NULL;
CREATE TRIGGER contact_events_immutable BEFORE UPDATE OR DELETE ON "contact_events"
  FOR EACH ROW EXECUTE FUNCTION contact_history_immutable();

-- Backfilled rows get their holder row and a "received" line by the seed.
INSERT INTO "contact_message_staff" ("message_id") SELECT "id" FROM "contact_messages";
INSERT INTO "contact_events" ("message_id", "kind", "actor_kind", "actor_name", "data", "version_after", "created_at")
SELECT "id", 'received', 'seed', 'Foodz', '{"turnstile":"seeded"}', "version", "created_at" FROM "contact_messages";

-- ---------------------------------------------------------------- contact: helpers

-- Who works the inbox: non-demo SUPPORT and ADMIN.
CREATE OR REPLACE FUNCTION app_contact_staff() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT app_role() IN ('support', 'admin') AND NOT app_is_demo() $$;

CREATE OR REPLACE FUNCTION app_contact_event(target uuid, k text, v integer, d jsonb DEFAULT '{}',
  key uuid DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  id uuid;
BEGIN
  INSERT INTO contact_events (message_id, kind, actor_kind, actor_id, actor_name, actor_role, data,
    version_after, idempotency_key, created_at)
  VALUES (target, k,
    CASE app_role() WHEN 'system' THEN 'system' WHEN 'support' THEN 'staff' WHEN 'admin' THEN 'staff' ELSE 'sender' END,
    CASE WHEN app_role() IN ('support', 'admin') THEN app_user_id() END,
    CASE WHEN app_role() IN ('support', 'admin') THEN app_actor_name() WHEN app_role() = 'system' THEN 'Foodz' END,
    CASE WHEN app_role() IN ('support', 'admin') THEN app_role() END,
    d, v, key, app_now())
  RETURNING contact_events.id INTO id;
  RETURN id;
END
$$;

-- The latest step, for STALE_VERSION's words ("Noor Rahman closed this message a moment ago.").
CREATE OR REPLACE FUNCTION app_contact_stale(target uuid, current_version integer) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'stale', 'latestVersion', current_version,
      'step', e.kind, 'by', e.actor_name, 'at', app_iso(e.created_at))
    FROM contact_events e WHERE e.message_id = target
    ORDER BY e.created_at DESC, e.id DESC LIMIT 1
  $$;

-- A message a write may touch: locked, and readable by this staff member (REAL rows only).
CREATE OR REPLACE FUNCTION app_contact_lock(target uuid) RETURNS contact_messages
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
BEGIN
  SELECT * INTO m FROM contact_messages WHERE id = target FOR UPDATE;
  IF NOT FOUND OR m.pool <> 'REAL' THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM contact_message_staff WHERE message_id = target FOR UPDATE;
  RETURN m;
END
$$;

-- The staff an ADMIN may hand a message to: non-demo SUPPORT and ADMIN with two-factor, not banned.
CREATE OR REPLACE FUNCTION app_inbox_staff() RETURNS TABLE (id uuid, name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT u.id, u.name, u.role FROM users u
    WHERE app_role() IN ('admin', 'system') AND NOT app_is_demo()
      AND u.role IN ('support', 'admin') AND NOT u.is_demo AND coalesce(u.two_factor_enabled, false)
      AND NOT coalesce(u.banned, false)
    ORDER BY u.name, u.id
  $$;

-- ---------------------------------------------------------------- contact: the form (§5.1)

-- p: { key, topic, name, email, phone, phoneE164, orderRef, message, urgent, dueAt, dueMinutes,
-- amberMinutes, networkHash }. The sender comes from the session: a signed-in sender's address
-- is the account's, whatever was sent. Answers { outcome: ok | replayed | conflict | limited }.
CREATE OR REPLACE FUNCTION app_contact_submit(p jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  key uuid := (p ->> 'key')::uuid;
  me uuid := app_user_id();
  sender_email text := lower(p ->> 'email');
  existing contact_messages%ROWTYPE;
  m contact_messages%ROWTYPE;
  recent integer;
BEGIN
  IF app_role() = 'system' THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  IF me IS NOT NULL THEN
    SELECT lower(email) INTO sender_email FROM users WHERE id = me;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('contact:arrival:' || coalesce(sender_email, '')));
  SELECT * INTO existing FROM contact_messages WHERE idempotency_key = key;
  IF FOUND THEN
    IF existing.email = sender_email AND existing.user_id IS NOT DISTINCT FROM me THEN
      RETURN jsonb_build_object('outcome', 'replayed', 'id', existing.id, 'number', existing.number);
    END IF;
    RETURN jsonb_build_object('outcome', 'conflict');
  END IF;
  -- §12's backstop for the daily network limit, when Redis is down: the 21st in 24 hours.
  IF p ->> 'networkHash' IS NOT NULL THEN
    SELECT count(*) INTO recent FROM contact_messages
    WHERE network_hash = p ->> 'networkHash' AND received_at > app_now() - interval '24 hours';
    IF recent >= 20 THEN
      RETURN jsonb_build_object('outcome', 'limited');
    END IF;
  END IF;
  INSERT INTO contact_messages (id, name, email, phone, phone_e164, message, status, topic, order_ref,
    user_id, pool, urgent, clock_started_at, due_minutes, amber_minutes, due_at, network_hash,
    received_at, last_activity_at, created_at, updated_at, idempotency_key)
  VALUES (gen_random_uuid(), p ->> 'name', sender_email, nullif(p ->> 'phone', ''), nullif(p ->> 'phoneE164', ''),
    p ->> 'message', 'NEW', p ->> 'topic', nullif(p ->> 'orderRef', ''), me,
    CASE WHEN app_is_demo() THEN 'DEMO' ELSE 'REAL' END, coalesce((p ->> 'urgent')::boolean, false),
    app_now(), (p ->> 'dueMinutes')::int, (p ->> 'amberMinutes')::int, app_utc(p ->> 'dueAt'),
    p ->> 'networkHash', app_now(), app_now(), app_now(), app_now(), key)
  RETURNING * INTO m;
  INSERT INTO contact_message_staff (message_id) VALUES (m.id);
  PERFORM app_contact_event(m.id, 'received', 1, '{"turnstile":"passed"}', key);
  RETURN jsonb_build_object('outcome', 'ok', 'id', m.id, 'number', m.number);
END
$$;

-- ---------------------------------------------------------------- contact: holders (§1.3)

CREATE OR REPLACE FUNCTION app_contact_take(target uuid, expected integer, take_over boolean) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
  s contact_message_staff%ROWTYPE;
  me uuid := app_user_id();
BEGIN
  IF NOT app_contact_staff() THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  m := app_contact_lock(target);
  IF m.id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF m.status = 'CLOSED' THEN RETURN jsonb_build_object('outcome', 'closed'); END IF;
  IF m.status = 'SPAM' THEN RETURN jsonb_build_object('outcome', 'spam'); END IF;
  IF m.version <> expected THEN RETURN app_contact_stale(target, m.version); END IF;
  SELECT * INTO s FROM contact_message_staff WHERE message_id = target;
  IF s.holder_id = me THEN
    RETURN jsonb_build_object('outcome', 'ok', 'version', m.version, 'step', 'none');
  END IF;
  IF s.holder_id IS NOT NULL AND NOT take_over THEN
    RETURN jsonb_build_object('outcome', 'already-taken', 'holder', s.holder_name);
  END IF;
  UPDATE contact_message_staff SET holder_id = me, holder_name = app_actor_name(),
    held_since = app_now(), holder_active_at = app_now()
  WHERE message_id = target;
  UPDATE contact_messages SET status = CASE WHEN status = 'NEW' THEN 'OPEN' ELSE status END,
    version = version + 1, last_activity_at = app_now()
  WHERE id = target;
  IF s.holder_id IS NOT NULL THEN
    PERFORM app_contact_event(target, 'taken-over', m.version + 1,
      jsonb_build_object('fromId', s.holder_id, 'fromName', s.holder_name));
    RETURN jsonb_build_object('outcome', 'ok', 'version', m.version + 1, 'step', 'taken-over', 'from', s.holder_name);
  END IF;
  PERFORM app_contact_event(target, 'taken', m.version + 1);
  RETURN jsonb_build_object('outcome', 'ok', 'version', m.version + 1, 'step', 'taken');
END
$$;

CREATE OR REPLACE FUNCTION app_contact_release(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
  s contact_message_staff%ROWTYPE;
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  m := app_contact_lock(target);
  IF m.id IS NULL THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  SELECT * INTO s FROM contact_message_staff WHERE message_id = target;
  IF s.holder_id IS NULL THEN RETURN jsonb_build_object('outcome', 'invalid-state'); END IF;
  IF s.holder_id <> app_user_id() AND app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  IF m.version <> expected THEN RETURN app_contact_stale(target, m.version); END IF;
  UPDATE contact_message_staff SET holder_id = NULL, holder_name = NULL, held_since = NULL,
    holder_active_at = NULL WHERE message_id = target;
  UPDATE contact_messages SET version = version + 1, last_activity_at = app_now() WHERE id = target;
  PERFORM app_contact_event(target, 'released', m.version + 1);
  RETURN jsonb_build_object('outcome', 'ok', 'version', m.version + 1);
END
$$;

CREATE OR REPLACE FUNCTION app_contact_assign(target uuid, expected integer, assignee uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
  who record;
BEGIN
  IF app_role() <> 'admin' OR app_is_demo() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  SELECT * INTO who FROM app_inbox_staff() i WHERE i.id = assignee;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'bad-assignee'); END IF;
  m := app_contact_lock(target);
  IF m.id IS NULL THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF m.status = 'CLOSED' THEN RETURN jsonb_build_object('outcome', 'closed'); END IF;
  IF m.status = 'SPAM' THEN RETURN jsonb_build_object('outcome', 'spam'); END IF;
  IF m.version <> expected THEN RETURN app_contact_stale(target, m.version); END IF;
  UPDATE contact_message_staff SET holder_id = who.id, holder_name = left(who.name, 120),
    held_since = app_now(), holder_active_at = app_now() WHERE message_id = target;
  UPDATE contact_messages SET status = CASE WHEN status = 'NEW' THEN 'OPEN' ELSE status END,
    version = version + 1, last_activity_at = app_now() WHERE id = target;
  PERFORM app_contact_event(target, 'assigned', m.version + 1,
    jsonb_build_object('toId', who.id, 'toName', left(who.name, 120)));
  RETURN jsonb_build_object('outcome', 'ok', 'version', m.version + 1, 'to', who.name);
END
$$;

-- ---------------------------------------------------------------- contact: replies (§1.5)

-- Queues a reply; takes the message when nobody holds it. Answers the first result for a key.
-- The undo window counts on the database's clock (3 to 60 seconds), the one the send step reads.
CREATE OR REPLACE FUNCTION app_contact_reply(target uuid, expected integer, reply_body text,
  then_step text, key uuid, delay_seconds integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
  s contact_message_staff%ROWTYPE;
  r contact_replies%ROWTYPE;
  live integer;
  took boolean := false;
  v integer;
  send_at timestamp(3) := app_now() + make_interval(secs => greatest(3, least(60, delay_seconds)));
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  SELECT * INTO m FROM contact_messages WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF m.pool = 'DEMO' THEN RETURN jsonb_build_object('outcome', 'demo-pool'); END IF;
  SELECT * INTO r FROM contact_replies WHERE idempotency_key = key;
  IF FOUND THEN
    IF r.message_id <> target OR r.staff_id IS DISTINCT FROM app_user_id() THEN
      RETURN jsonb_build_object('outcome', 'conflict');
    END IF;
    RETURN jsonb_build_object('outcome', 'ok', 'replayed', true, 'replyId', r.id,
      'sendAfter', app_iso(r.send_after), 'version', m.version);
  END IF;
  SELECT * INTO s FROM contact_message_staff WHERE message_id = target FOR UPDATE;
  IF m.status = 'CLOSED' THEN RETURN jsonb_build_object('outcome', 'closed'); END IF;
  IF m.status = 'SPAM' THEN RETURN jsonb_build_object('outcome', 'spam'); END IF;
  IF s.holder_id IS NOT NULL AND s.holder_id <> app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'not-holder', 'holder', s.holder_name);
  END IF;
  SELECT count(*) INTO live FROM contact_replies WHERE message_id = target AND state <> 'UNDONE';
  IF live >= 20 THEN RETURN jsonb_build_object('outcome', 'too-long'); END IF;
  IF m.version <> expected THEN RETURN app_contact_stale(target, m.version); END IF;
  IF then_step NOT IN ('keep', 'close') OR char_length(reply_body) NOT BETWEEN 10 AND 2000 THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  v := m.version + 1;
  IF s.holder_id IS NULL THEN
    took := true;
    UPDATE contact_message_staff SET holder_id = app_user_id(), holder_name = app_actor_name(),
      held_since = app_now(), holder_active_at = app_now() WHERE message_id = target;
    PERFORM app_contact_event(target, 'taken', v);
  ELSE
    UPDATE contact_message_staff SET holder_active_at = app_now() WHERE message_id = target;
  END IF;
  INSERT INTO contact_replies (message_id, body, state, then_step, send_after, undo_until, staff_id,
    staff_name, staff_role, idempotency_key, created_at)
  VALUES (target, reply_body, 'QUEUED', then_step, send_at, send_at, app_user_id(),
    app_actor_name(), app_role(), key, app_now())
  RETURNING * INTO r;
  UPDATE contact_messages SET status = CASE WHEN status = 'NEW' THEN 'OPEN' ELSE status END,
    version = v, last_activity_at = app_now() WHERE id = target;
  PERFORM app_contact_event(target, 'reply-queued', v,
    jsonb_build_object('replyId', r.id, 'then', then_step), key);
  RETURN jsonb_build_object('outcome', 'ok', 'replayed', false, 'replyId', r.id,
    'sendAfter', app_iso(r.send_after), 'version', v, 'took', took);
END
$$;

-- Undo inside the window, by the author only. Answers the words so the composer gets them back.
CREATE OR REPLACE FUNCTION app_contact_reply_undo(reply uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r contact_replies%ROWTYPE;
  m contact_messages%ROWTYPE;
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  SELECT * INTO r FROM contact_replies WHERE id = reply;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  SELECT * INTO m FROM contact_messages WHERE id = r.message_id FOR UPDATE;
  IF m.pool <> 'REAL' THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  SELECT * INTO r FROM contact_replies WHERE id = reply FOR UPDATE;
  IF r.staff_id IS DISTINCT FROM app_user_id() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  IF r.state = 'UNDONE' THEN
    RETURN jsonb_build_object('outcome', 'ok', 'replayed', true, 'version', m.version, 'body', NULL);
  END IF;
  IF r.state <> 'QUEUED' OR r.undo_until IS NULL THEN
    RETURN jsonb_build_object('outcome', 'already-sent');
  END IF;
  IF r.undo_until < app_now() THEN RETURN jsonb_build_object('outcome', 'window-over'); END IF;
  UPDATE contact_replies SET state = 'UNDONE', body = NULL WHERE id = reply;
  UPDATE contact_messages SET version = version + 1, last_activity_at = app_now() WHERE id = m.id;
  PERFORM app_contact_event(m.id, 'reply-undone', m.version + 1, jsonb_build_object('replyId', reply));
  RETURN jsonb_build_object('outcome', 'ok', 'replayed', false, 'version', m.version + 1,
    'body', r.body, 'then', r.then_step, 'messageId', m.id);
END
$$;

-- Try again (A169.4): a FAILED reply is queued once more, sent at once, with no Undo.
CREATE OR REPLACE FUNCTION app_contact_reply_retry(reply uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r contact_replies%ROWTYPE;
  m contact_messages%ROWTYPE;
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  SELECT * INTO r FROM contact_replies WHERE id = reply;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  SELECT * INTO m FROM contact_messages WHERE id = r.message_id FOR UPDATE;
  IF m.pool <> 'REAL' THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  SELECT * INTO r FROM contact_replies WHERE id = reply FOR UPDATE;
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

-- The send step (system only): QUEUED and due, or SENDING again on a retry, becomes SENDING.
CREATE OR REPLACE FUNCTION app_contact_reply_claim(reply uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r contact_replies%ROWTYPE;
  m contact_messages%ROWTYPE;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform sends replies' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM contact_replies WHERE id = reply;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'skip', 'state', 'GONE'); END IF;
  SELECT * INTO m FROM contact_messages WHERE id = r.message_id FOR UPDATE;
  SELECT * INTO r FROM contact_replies WHERE id = reply FOR UPDATE;
  IF r.state NOT IN ('QUEUED', 'SENDING') OR r.send_after > app_now() THEN
    RETURN jsonb_build_object('outcome', 'skip', 'state', r.state,
      'early', r.state = 'QUEUED' AND r.send_after > app_now());
  END IF;
  UPDATE contact_replies SET state = 'SENDING', claimed_at = app_now(), attempts = attempts + 1
  WHERE id = reply;
  RETURN jsonb_build_object('outcome', 'ok', 'messageId', m.id, 'number', m.number,
    'email', m.email, 'name', m.name, 'body', r.body, 'then', r.then_step, 'staffName', r.staff_name,
    'receivedAt', app_iso(m.received_at), 'topic', m.topic);
END
$$;

CREATE OR REPLACE FUNCTION app_contact_reply_sent(reply uuid, provider_id text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r contact_replies%ROWTYPE;
  m contact_messages%ROWTYPE;
  v integer;
  closes boolean;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform sends replies' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM contact_replies WHERE id = reply;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'skip'); END IF;
  SELECT * INTO m FROM contact_messages WHERE id = r.message_id FOR UPDATE;
  SELECT * INTO r FROM contact_replies WHERE id = reply FOR UPDATE;
  IF r.state <> 'SENDING' THEN RETURN jsonb_build_object('outcome', 'skip', 'state', r.state); END IF;
  UPDATE contact_replies SET state = 'SENT', sent_at = app_now(), undo_until = NULL,
    provider_message_id = left(provider_id, 200) WHERE id = reply;
  v := m.version + 1;
  closes := r.then_step = 'close' AND m.status IN ('NEW', 'OPEN', 'WAITING');
  UPDATE contact_messages SET reply_count = least(reply_count + 1, 20), version = v,
    last_activity_at = app_now(),
    status = CASE WHEN closes THEN 'CLOSED' ELSE status END,
    outcome = CASE WHEN closes THEN 'answered' ELSE outcome END,
    closed_at = CASE WHEN closes THEN app_now() ELSE closed_at END,
    due_at = CASE WHEN closes THEN NULL ELSE due_at END,
    no_clock = CASE WHEN closes THEN 'closed' ELSE no_clock END
  WHERE id = m.id;
  PERFORM app_contact_event(m.id, 'reply-sent', v, jsonb_build_object('replyId', reply));
  IF closes THEN
    UPDATE contact_message_staff SET closed_by = r.staff_id, closed_by_name = r.staff_name
    WHERE message_id = m.id;
    PERFORM app_contact_event(m.id, 'closed', v, jsonb_build_object('outcome', 'answered', 'byReply', true));
  END IF;
  RETURN jsonb_build_object('outcome', 'ok', 'closed', closes);
END
$$;

CREATE OR REPLACE FUNCTION app_contact_reply_failed(reply uuid, error_code text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r contact_replies%ROWTYPE;
  m contact_messages%ROWTYPE;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform sends replies' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM contact_replies WHERE id = reply;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'skip'); END IF;
  SELECT * INTO m FROM contact_messages WHERE id = r.message_id FOR UPDATE;
  SELECT * INTO r FROM contact_replies WHERE id = reply FOR UPDATE;
  IF r.state NOT IN ('QUEUED', 'SENDING') THEN
    RETURN jsonb_build_object('outcome', 'skip', 'state', r.state);
  END IF;
  UPDATE contact_replies SET state = 'FAILED', failed_at = app_now(), undo_until = NULL,
    last_error = left(error_code, 40) WHERE id = reply;
  UPDATE contact_message_staff SET failed_reply_id = reply WHERE message_id = m.id;
  UPDATE contact_messages SET version = version + 1, last_activity_at = app_now() WHERE id = m.id;
  PERFORM app_contact_event(m.id, 'reply-failed', m.version + 1, jsonb_build_object('replyId', reply));
  RETURN jsonb_build_object('outcome', 'ok', 'staffId', r.staff_id, 'number', m.number);
END
$$;

-- ---------------------------------------------------------------- contact: notes, close, spam

CREATE OR REPLACE FUNCTION app_contact_note(target uuid, note_body text, key uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
  n contact_notes%ROWTYPE;
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  m := app_contact_lock(target);
  IF m.id IS NULL THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  SELECT * INTO n FROM contact_notes WHERE idempotency_key = key;
  IF FOUND THEN
    IF n.message_id <> target OR n.staff_id IS DISTINCT FROM app_user_id() THEN
      RETURN jsonb_build_object('outcome', 'conflict');
    END IF;
    RETURN jsonb_build_object('outcome', 'ok', 'replayed', true, 'noteId', n.id);
  END IF;
  IF m.status = 'SPAM' THEN RETURN jsonb_build_object('outcome', 'spam'); END IF;
  IF char_length(note_body) NOT BETWEEN 1 AND 500 THEN RETURN jsonb_build_object('outcome', 'invalid'); END IF;
  INSERT INTO contact_notes (message_id, staff_id, staff_name, staff_role, body, idempotency_key, created_at)
  VALUES (target, app_user_id(), app_actor_name(), app_role(), note_body, key, app_now())
  RETURNING * INTO n;
  -- Notes never move the version (§0): a note never makes a colleague's reply stale.
  UPDATE contact_messages SET note_count = note_count + 1, last_activity_at = app_now() WHERE id = target;
  RETURN jsonb_build_object('outcome', 'ok', 'replayed', false, 'noteId', n.id);
END
$$;

CREATE OR REPLACE FUNCTION app_contact_close(target uuid, expected integer, close_outcome text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
  s contact_message_staff%ROWTYPE;
  v integer;
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  IF close_outcome NOT IN ('answered', 'no-answer-needed') THEN RETURN jsonb_build_object('outcome', 'invalid'); END IF;
  m := app_contact_lock(target);
  IF m.id IS NULL THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF m.status = 'CLOSED' THEN RETURN jsonb_build_object('outcome', 'closed'); END IF;
  IF m.status = 'SPAM' THEN RETURN jsonb_build_object('outcome', 'spam'); END IF;
  SELECT * INTO s FROM contact_message_staff WHERE message_id = target;
  IF s.holder_id IS NOT NULL AND s.holder_id <> app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'not-holder', 'holder', s.holder_name);
  END IF;
  IF m.version <> expected THEN RETURN app_contact_stale(target, m.version); END IF;
  v := m.version + 1;
  IF s.holder_id IS NULL THEN
    UPDATE contact_message_staff SET holder_id = app_user_id(), holder_name = app_actor_name(),
      held_since = app_now() WHERE message_id = target;
    PERFORM app_contact_event(target, 'taken', v);
  END IF;
  UPDATE contact_message_staff SET closed_by = app_user_id(), closed_by_name = app_actor_name(),
    holder_active_at = app_now() WHERE message_id = target;
  UPDATE contact_messages SET status = 'CLOSED', outcome = close_outcome, closed_at = app_now(),
    due_at = NULL, no_clock = 'closed', version = v, last_activity_at = app_now()
  WHERE id = target;
  PERFORM app_contact_event(target, 'closed', v, jsonb_build_object('outcome', close_outcome));
  RETURN jsonb_build_object('outcome', 'ok', 'version', v);
END
$$;

-- Reopen (A171.4): OPEN, held by whoever reopened it, with a fresh clock the service worked out.
CREATE OR REPLACE FUNCTION app_contact_reopen(target uuid, expected integer, due timestamp(3),
  minutes integer, amber integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
  v integer;
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  m := app_contact_lock(target);
  IF m.id IS NULL THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF m.status <> 'CLOSED' THEN RETURN jsonb_build_object('outcome', 'invalid-state'); END IF;
  IF m.version <> expected THEN RETURN app_contact_stale(target, m.version); END IF;
  v := m.version + 1;
  UPDATE contact_message_staff SET holder_id = app_user_id(), holder_name = app_actor_name(),
    held_since = app_now(), holder_active_at = app_now(), closed_by = NULL, closed_by_name = NULL
  WHERE message_id = target;
  UPDATE contact_messages SET status = 'OPEN', outcome = NULL, closed_at = NULL, no_clock = NULL,
    clock_started_at = app_now(), due_at = due, due_minutes = minutes, amber_minutes = amber,
    version = v, last_activity_at = app_now()
  WHERE id = target;
  PERFORM app_contact_event(target, 'reopened', v, '{"by":"staff"}');
  RETURN jsonb_build_object('outcome', 'ok', 'version', v);
END
$$;

CREATE OR REPLACE FUNCTION app_contact_spam(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
  v integer;
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  m := app_contact_lock(target);
  IF m.id IS NULL THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF m.status = 'SPAM' THEN RETURN jsonb_build_object('outcome', 'spam'); END IF;
  IF m.status = 'CLOSED' THEN RETURN jsonb_build_object('outcome', 'closed'); END IF;
  IF EXISTS (SELECT 1 FROM contact_replies WHERE message_id = target AND state IN ('QUEUED', 'SENDING')) THEN
    RETURN jsonb_build_object('outcome', 'reply-pending');
  END IF;
  IF m.version <> expected THEN RETURN app_contact_stale(target, m.version); END IF;
  v := m.version + 1;
  UPDATE contact_message_staff SET holder_id = NULL, holder_name = NULL, held_since = NULL,
    holder_active_at = NULL WHERE message_id = target;
  UPDATE contact_messages SET status = 'SPAM', spam_at = app_now(), due_at = NULL, no_clock = 'spam',
    version = v, last_activity_at = app_now()
  WHERE id = target;
  PERFORM app_contact_event(target, 'spam', v, '{"how":"staff"}');
  RETURN jsonb_build_object('outcome', 'ok', 'version', v);
END
$$;

-- Not spam (A173.3): back to Open, its clock counted from when it arrived.
CREATE OR REPLACE FUNCTION app_contact_not_spam(target uuid, expected integer, due timestamp(3),
  minutes integer, amber integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m contact_messages%ROWTYPE;
  v integer;
BEGIN
  IF NOT app_contact_staff() THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  m := app_contact_lock(target);
  IF m.id IS NULL THEN RETURN jsonb_build_object('outcome', 'not-found'); END IF;
  IF m.status <> 'SPAM' THEN RETURN jsonb_build_object('outcome', 'invalid-state'); END IF;
  IF m.version <> expected THEN RETURN app_contact_stale(target, m.version); END IF;
  v := m.version + 1;
  UPDATE contact_messages SET status = 'OPEN', spam_at = NULL, no_clock = NULL,
    clock_started_at = m.received_at, due_at = due, due_minutes = minutes, amber_minutes = amber,
    version = v, last_activity_at = app_now()
  WHERE id = target;
  PERFORM app_contact_event(target, 'not-spam', v);
  RETURN jsonb_build_object('outcome', 'ok', 'version', v);
END
$$;

-- ---------------------------------------------------------------- reviews: share columns (§2.1)

ALTER TABLE "reviews"
  ADD COLUMN "share_state" TEXT NOT NULL DEFAULT 'PRIVATE',
  ADD COLUMN "shareable" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "shared_at" TIMESTAMP(3),
  ADD COLUMN "withdrawn_at" TIMESTAMP(3),
  ADD COLUMN "published_at" TIMESTAMP(3),
  ADD COLUMN "first_published_at" TIMESTAMP(3),
  ADD COLUMN "words_changed_at" TIMESTAMP(3),
  ADD COLUMN "hidden_reason" TEXT,
  ADD COLUMN "hidden_message" TEXT,
  ADD COLUMN "share_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "is_sample" BOOLEAN NOT NULL DEFAULT false;
-- U12: every comment written before F14 stays private for good; new ones may be shared.
ALTER TABLE "reviews" ALTER COLUMN "shareable" SET DEFAULT true;

ALTER TABLE "reviews"
  ADD CONSTRAINT "reviews_public_id_key" UNIQUE ("public_id"),
  ADD CONSTRAINT "reviews_share_state" CHECK ("share_state" IN
    ('PRIVATE', 'WAITING', 'PUBLISHED', 'NOT_PUBLISHED', 'WITHDRAWN')),
  ADD CONSTRAINT "reviews_shareable" CHECK ("shareable" OR "share_state" = 'PRIVATE'),
  ADD CONSTRAINT "reviews_shared_words" CHECK ("share_state" IN ('PRIVATE', 'WITHDRAWN') OR "comment" IS NOT NULL),
  ADD CONSTRAINT "reviews_share_pool" CHECK ("pool" = 'REAL' OR "share_state" = 'PRIVATE'),
  ADD CONSTRAINT "reviews_hidden" CHECK (("share_state" = 'NOT_PUBLISHED') = ("hidden_reason" IS NOT NULL)),
  ADD CONSTRAINT "reviews_hidden_reason" CHECK ("hidden_reason" IS NULL OR "hidden_reason" IN
    ('offensive', 'personal-details', 'off-topic', 'delivery', 'spam', 'other')),
  ADD CONSTRAINT "reviews_hidden_message" CHECK (
    ("hidden_reason" = 'other') = ("hidden_message" IS NOT NULL)
    AND ("hidden_message" IS NULL OR char_length("hidden_message") BETWEEN 10 AND 300));

CREATE INDEX "reviews_public_idx" ON "reviews" ("menu_item_id", "first_published_at" DESC, "id")
  WHERE "share_state" = 'PUBLISHED' AND "status" = 'PUBLISHED' AND "pool" = 'REAL'
    AND NOT "author_banned" AND "user_id" IS NOT NULL AND "comment" IS NOT NULL;
CREATE INDEX "reviews_share_state_idx" ON "reviews" ("share_state") WHERE "share_state" <> 'PRIVATE';

-- §2.3 (trimmed): what only staff read about a shared review.
CREATE TABLE "review_moderation" (
  "review_id" UUID PRIMARY KEY REFERENCES "reviews"("id") ON DELETE CASCADE,
  "due_at" TIMESTAMP(3),
  "report_due_at" TIMESTAMP(3),
  "report_personal" BOOLEAN NOT NULL DEFAULT false,
  "published_by" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "published_by_name" TEXT,
  "hidden_by" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "hidden_by_name" TEXT,
  "hidden_at" TIMESTAMP(3),
  "hidden_note" TEXT,
  "published_words" TEXT,
  "published_words_at" TIMESTAMP(3),
  CONSTRAINT "review_moderation_note" CHECK ("hidden_note" IS NULL OR char_length("hidden_note") <= 500)
);

-- §2.4: reports, one per account per review for good.
CREATE TABLE "review_reports" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "review_id" UUID NOT NULL REFERENCES "reviews"("id") ON DELETE CASCADE,
  "reporter_id" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "reporter_short_name" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "note" TEXT,
  "closed_at" TIMESTAMP(3),
  "closed_how" TEXT,
  "closed_by" UUID,
  "is_sample" BOOLEAN NOT NULL DEFAULT false,
  "idempotency_key" UUID NOT NULL UNIQUE,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "review_reports_once" UNIQUE ("review_id", "reporter_id"),
  CONSTRAINT "review_reports_reason" CHECK ("reason" IN ('offensive', 'personal-details', 'off-topic', 'spam', 'other')),
  CONSTRAINT "review_reports_note" CHECK (("reason" <> 'other' OR "note" IS NOT NULL)
    AND ("note" IS NULL OR char_length("note") BETWEEN 10 AND 300)),
  CONSTRAINT "review_reports_closed" CHECK (("closed_at" IS NULL) = ("closed_how" IS NULL)
    AND ("closed_how" IS NULL OR "closed_how" IN ('kept', 'upheld', 'changed')))
);
CREATE INDEX "review_reports_open_idx" ON "review_reports" ("review_id") WHERE "closed_at" IS NULL;
CREATE INDEX "review_reports_reporter_idx" ON "review_reports" ("reporter_id") WHERE "reporter_id" IS NOT NULL;

-- §2.5: the review's history; codes, ids and versions only, never the words.
CREATE TABLE "review_events" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "review_id" UUID NOT NULL REFERENCES "reviews"("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" UUID,
  "actor_name" TEXT,
  "actor_role" TEXT,
  "data" JSONB NOT NULL DEFAULT '{}',
  "share_version_after" INTEGER NOT NULL,
  "idempotency_key" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "review_events_actor" CHECK ("actor_kind" IN ('author', 'staff', 'customer', 'system', 'seed'))
);
CREATE INDEX "review_events_review_idx" ON "review_events" ("review_id", "created_at" DESC, "id");
CREATE UNIQUE INDEX "review_events_key" ON "review_events" ("idempotency_key", "kind")
  WHERE "idempotency_key" IS NOT NULL;
CREATE TRIGGER review_events_immutable BEFORE UPDATE OR DELETE ON "review_events"
  FOR EACH ROW EXECUTE FUNCTION contact_history_immutable();

-- ---------------------------------------------------------------- reviews: what's public (§2.6)

CREATE OR REPLACE FUNCTION app_review_is_public(r reviews) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT r.share_state = 'PUBLISHED' AND r.status = 'PUBLISHED' AND r.pool = 'REAL'
      AND NOT r.author_banned AND r.user_id IS NOT NULL AND r.comment IS NOT NULL
      AND EXISTS (SELECT 1 FROM menu_items d WHERE d.id = r.menu_item_id AND d.on_menu)
  $$;

-- "Priya S.": the first name and the last name's initial, nothing else (c:L1071).
CREATE OR REPLACE FUNCTION app_short_name(full_name text) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$
    WITH p AS (
      SELECT array_remove(regexp_split_to_array(btrim(coalesce(full_name, '')), '\s+'), '') AS parts
    )
    SELECT CASE
      WHEN coalesce(array_length(parts, 1), 0) = 0 THEN 'A customer'
      WHEN array_length(parts, 1) = 1 THEN left(parts[1], 40)
      ELSE left(parts[1], 40) || ' ' || upper(left(parts[array_length(parts, 1)], 1)) || '.' END
    FROM p
  $$;

-- The dish page's reviews (§7.14): public rows only, as a visitor may read them.
CREATE OR REPLACE FUNCTION app_public_reviews(dish uuid, lim integer)
  RETURNS TABLE (public_id uuid, rating integer, comment text, author text,
    first_published_at timestamp(3), edited boolean, total bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    WITH visible AS (
      SELECT r.* FROM reviews r
      WHERE r.menu_item_id = dish AND r.share_state = 'PUBLISHED' AND app_review_is_public(r)
    )
    SELECT v.public_id, v.rating, v.comment, app_short_name(u.name), v.first_published_at,
      v.words_changed_at IS NOT NULL, (SELECT count(*) FROM visible)
    FROM visible v JOIN users u ON u.id = v.user_id
    ORDER BY v.first_published_at DESC, v.id DESC
    LIMIT least(greatest(lim, 1), 20)
  $$;

-- ---------------------------------------------------------------- reviews: triggers

CREATE OR REPLACE FUNCTION app_review_event(target uuid, k text, v integer, actor text,
  d jsonb DEFAULT '{}', key uuid DEFAULT NULL) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public
  AS $$
    INSERT INTO review_events (review_id, kind, actor_kind, actor_id, actor_name, actor_role, data,
      share_version_after, idempotency_key, created_at)
    VALUES (target, k, actor,
      CASE WHEN actor IN ('staff', 'author', 'customer') THEN app_user_id() END,
      CASE WHEN actor = 'staff' THEN app_actor_name() WHEN actor = 'system' THEN 'Foodz' END,
      CASE WHEN actor = 'staff' THEN app_role() END, d, v, key, app_now())
  $$;

-- §2.2: changed words send a shared review back to review; cleared words withdraw it. Runs after
-- F9's ratings_guard_write (trigger names sort), and before the guard below.
CREATE OR REPLACE FUNCTION reviews_share_follow() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  was_published boolean := OLD.share_state = 'PUBLISHED';
BEGIN
  IF NEW.comment IS NOT DISTINCT FROM OLD.comment
    OR OLD.share_state NOT IN ('WAITING', 'PUBLISHED', 'NOT_PUBLISHED')
    OR NEW.share_state IS DISTINCT FROM OLD.share_state THEN
    RETURN NEW;
  END IF;
  NEW.share_version := OLD.share_version + 1;
  IF NEW.comment IS NULL THEN
    NEW.share_state := 'WITHDRAWN';
    NEW.withdrawn_at := app_now();
    NEW.hidden_reason := NULL;
    NEW.hidden_message := NULL;
    UPDATE review_reports SET closed_at = app_now(), closed_how = 'changed'
    WHERE review_id = OLD.id AND closed_at IS NULL;
    UPDATE review_moderation SET due_at = NULL, report_due_at = NULL, report_personal = false
    WHERE review_id = OLD.id;
    PERFORM app_review_event(OLD.id, 'withdrawn', NEW.share_version, 'author', '{"how":"cleared"}');
    RETURN NEW;
  END IF;
  NEW.share_state := 'WAITING';
  NEW.words_changed_at := app_now();
  NEW.hidden_reason := NULL;
  NEW.hidden_message := NULL;
  UPDATE review_reports SET closed_at = app_now(), closed_how = 'changed'
  WHERE review_id = OLD.id AND closed_at IS NULL;
  INSERT INTO review_moderation (review_id, due_at, published_words, published_words_at)
  VALUES (OLD.id, app_now() + interval '8 hours',
    CASE WHEN was_published THEN OLD.comment END, CASE WHEN was_published THEN app_now() END)
  ON CONFLICT (review_id) DO UPDATE SET due_at = excluded.due_at, report_due_at = NULL,
    report_personal = false,
    published_words = coalesce(excluded.published_words, review_moderation.published_words),
    published_words_at = coalesce(excluded.published_words_at, review_moderation.published_words_at);
  PERFORM app_review_event(OLD.id, 'edited', NEW.share_version, 'author',
    jsonb_build_object('wasPublished', was_published, 'from', OLD.share_state));
  RETURN NEW;
END
$$;
CREATE TRIGGER reviews_share_follow BEFORE UPDATE ON "reviews"
  FOR EACH ROW EXECUTE FUNCTION reviews_share_follow();

CREATE OR REPLACE FUNCTION reviews_share_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public
  AS $$
BEGIN
  IF coalesce(current_setting('foodz.seed_clear', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.public_id <> OLD.public_id OR (OLD.shareable = false AND NEW.shareable) THEN
    RAISE EXCEPTION 'permission denied: a review keeps its public id and stays unshareable'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.share_state <> OLD.share_state AND (OLD.share_state, NEW.share_state) NOT IN (
    ('PRIVATE', 'WAITING'), ('WAITING', 'PUBLISHED'), ('WAITING', 'NOT_PUBLISHED'),
    ('PUBLISHED', 'NOT_PUBLISHED'), ('NOT_PUBLISHED', 'PUBLISHED'), ('PUBLISHED', 'WAITING'),
    ('NOT_PUBLISHED', 'WAITING'), ('WAITING', 'WITHDRAWN'), ('PUBLISHED', 'WITHDRAWN'),
    ('NOT_PUBLISHED', 'WITHDRAWN'), ('WITHDRAWN', 'WAITING')) THEN
    RAISE EXCEPTION 'permission denied: a review may not move from % to %', OLD.share_state, NEW.share_state
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER reviews_share_guard BEFORE UPDATE ON "reviews"
  FOR EACH ROW EXECUTE FUNCTION reviews_share_guard();

-- ---------------------------------------------------------------- reviews: the author's writes

-- After F9's save, as the author: share (inside the window, shareable rows with words only) or
-- stop sharing. Answers { outcome: ok | not-shareable | not-open | no-comment | forbidden }.
CREATE OR REPLACE FUNCTION app_review_author_sync(target uuid, share boolean, due timestamp(3)) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r reviews%ROWTYPE;
  v integer;
BEGIN
  IF app_role() NOT IN ('customer', 'partner') THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  SELECT * INTO r FROM reviews WHERE id = target FOR UPDATE;
  IF NOT FOUND OR r.user_id IS DISTINCT FROM app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  IF share THEN
    IF r.share_state IN ('WAITING', 'PUBLISHED', 'NOT_PUBLISHED') THEN
      RETURN jsonb_build_object('outcome', 'ok', 'state', r.share_state, 'version', r.share_version);
    END IF;
    IF app_is_demo() OR r.pool <> 'REAL' OR NOT r.shareable THEN
      RETURN jsonb_build_object('outcome', 'not-shareable');
    END IF;
    IF NOT app_rating_open(r.order_id) THEN RETURN jsonb_build_object('outcome', 'not-open'); END IF;
    IF r.comment IS NULL THEN
      RETURN jsonb_build_object('outcome', 'ok', 'state', r.share_state, 'version', r.share_version);
    END IF;
    v := r.share_version + 1;
    UPDATE reviews SET share_state = 'WAITING', shared_at = app_now(), withdrawn_at = NULL,
      share_version = v WHERE id = target;
    INSERT INTO review_moderation (review_id, due_at) VALUES (target, due)
    ON CONFLICT (review_id) DO UPDATE SET due_at = excluded.due_at;
    PERFORM app_review_event(target, CASE WHEN r.share_state = 'WITHDRAWN' THEN 'shared-again' ELSE 'shared' END,
      v, 'author');
    RETURN jsonb_build_object('outcome', 'ok', 'state', 'WAITING', 'version', v);
  END IF;
  IF r.share_state NOT IN ('WAITING', 'PUBLISHED', 'NOT_PUBLISHED') THEN
    RETURN jsonb_build_object('outcome', 'ok', 'state', r.share_state, 'version', r.share_version);
  END IF;
  RETURN app_review_withdraw(target, r.share_version);
END
$$;

-- Stop sharing (U16): any time, by the author.
CREATE OR REPLACE FUNCTION app_review_withdraw(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r reviews%ROWTYPE;
  v integer;
BEGIN
  IF app_role() NOT IN ('customer', 'partner') THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  SELECT * INTO r FROM reviews WHERE id = target FOR UPDATE;
  IF NOT FOUND OR r.user_id IS DISTINCT FROM app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  IF r.share_state NOT IN ('WAITING', 'PUBLISHED', 'NOT_PUBLISHED') THEN
    RETURN jsonb_build_object('outcome', 'invalid-state', 'state', r.share_state);
  END IF;
  IF r.share_version <> expected THEN
    RETURN jsonb_build_object('outcome', 'stale', 'version', r.share_version);
  END IF;
  v := r.share_version + 1;
  UPDATE reviews SET share_state = 'WITHDRAWN', withdrawn_at = app_now(), hidden_reason = NULL,
    hidden_message = NULL, share_version = v WHERE id = target;
  UPDATE review_reports SET closed_at = app_now(), closed_how = 'changed'
  WHERE review_id = target AND closed_at IS NULL;
  UPDATE review_moderation SET due_at = NULL, report_due_at = NULL, report_personal = false
  WHERE review_id = target;
  PERFORM app_review_event(target, 'withdrawn', v, 'author');
  RETURN jsonb_build_object('outcome', 'ok', 'state', 'WITHDRAWN', 'version', v);
END
$$;

-- A report (C10) from a signed-in customer or partner, on a review that's public right now.
CREATE OR REPLACE FUNCTION app_review_report(target_public uuid, report_reason text, report_note text,
  key uuid, due timestamp(3)) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r reviews%ROWTYPE;
  existing review_reports%ROWTYPE;
  v integer;
  personal boolean := report_reason = 'personal-details';
BEGIN
  IF app_role() NOT IN ('customer', 'partner') THEN RETURN jsonb_build_object('outcome', 'forbidden'); END IF;
  IF app_is_demo() THEN RETURN jsonb_build_object('outcome', 'demo'); END IF;
  SELECT * INTO existing FROM review_reports WHERE idempotency_key = key;
  IF FOUND THEN
    IF existing.reporter_id IS DISTINCT FROM app_user_id() THEN RETURN jsonb_build_object('outcome', 'conflict'); END IF;
    RETURN jsonb_build_object('outcome', 'ok', 'replayed', true);
  END IF;
  SELECT * INTO r FROM reviews WHERE public_id = target_public FOR UPDATE;
  IF NOT FOUND OR NOT app_review_is_public(r) OR r.user_id = app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF EXISTS (SELECT 1 FROM review_reports WHERE review_id = r.id AND reporter_id = app_user_id()) THEN
    RETURN jsonb_build_object('outcome', 'duplicate');
  END IF;
  IF report_reason NOT IN ('offensive', 'personal-details', 'off-topic', 'spam', 'other')
    OR (report_reason = 'other' AND (report_note IS NULL OR char_length(report_note) NOT BETWEEN 10 AND 300)) THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  INSERT INTO review_reports (review_id, reporter_id, reporter_short_name, reason, note, idempotency_key, created_at)
  VALUES (r.id, app_user_id(), (SELECT app_short_name(name) FROM users WHERE id = app_user_id()),
    report_reason, CASE WHEN report_reason = 'other' THEN report_note END, key, app_now());
  v := r.share_version + 1;
  UPDATE reviews SET share_version = v WHERE id = r.id;
  INSERT INTO review_moderation (review_id, report_due_at, report_personal) VALUES (r.id, due, personal)
  ON CONFLICT (review_id) DO UPDATE SET
    report_due_at = least(coalesce(review_moderation.report_due_at, excluded.report_due_at), excluded.report_due_at),
    report_personal = review_moderation.report_personal OR excluded.report_personal;
  PERFORM app_review_event(r.id, 'reported', v, 'customer', jsonb_build_object('reason', report_reason), key);
  RETURN jsonb_build_object('outcome', 'ok', 'replayed', false);
END
$$;

-- ---------------------------------------------------------------- reviews: staff writes

CREATE OR REPLACE FUNCTION app_review_stale(target uuid, current_version integer) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', CASE WHEN e.actor_kind = 'author' THEN 'changed' ELSE 'stale' END,
      'latestVersion', current_version, 'step', e.kind, 'by', e.actor_name, 'at', app_iso(e.created_at))
    FROM review_events e WHERE e.review_id = target
    ORDER BY e.created_at DESC, e.id DESC LIMIT 1
  $$;

-- Publish (WAITING) or show again (NOT_PUBLISHED).
CREATE OR REPLACE FUNCTION app_review_publish(target uuid, mode text, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r reviews%ROWTYPE;
  v integer;
BEGIN
  IF app_role() NOT IN ('support', 'admin') OR app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  SELECT * INTO r FROM reviews WHERE id = target FOR UPDATE;
  IF NOT FOUND OR r.pool <> 'REAL' OR r.share_state = 'PRIVATE' THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  PERFORM 1 FROM review_moderation WHERE review_id = target FOR UPDATE;
  IF r.share_version <> expected THEN
    RETURN coalesce(app_review_stale(target, r.share_version), jsonb_build_object('outcome', 'stale'));
  END IF;
  IF r.share_state = 'WITHDRAWN' OR r.comment IS NULL THEN RETURN jsonb_build_object('outcome', 'not-shared'); END IF;
  IF (mode = 'publish' AND r.share_state <> 'WAITING') OR (mode = 'show-again' AND r.share_state <> 'NOT_PUBLISHED')
    OR mode NOT IN ('publish', 'show-again') THEN
    RETURN jsonb_build_object('outcome', 'invalid-state', 'state', r.share_state);
  END IF;
  IF r.author_banned THEN RETURN jsonb_build_object('outcome', 'author-banned'); END IF;
  IF r.status <> 'PUBLISHED' THEN RETURN jsonb_build_object('outcome', 'not-counted'); END IF;
  v := r.share_version + 1;
  UPDATE reviews SET share_state = 'PUBLISHED', published_at = app_now(),
    first_published_at = coalesce(first_published_at, app_now()), hidden_reason = NULL,
    hidden_message = NULL, share_version = v WHERE id = target;
  INSERT INTO review_moderation (review_id) VALUES (target) ON CONFLICT (review_id) DO NOTHING;
  UPDATE review_moderation SET due_at = NULL, published_by = app_user_id(),
    published_by_name = app_actor_name(), published_words = NULL, published_words_at = NULL
  WHERE review_id = target;
  PERFORM app_review_event(target, CASE WHEN mode = 'publish' THEN 'published' ELSE 'shown-again' END, v, 'staff');
  RETURN jsonb_build_object('outcome', 'ok', 'version', v);
END
$$;

-- Hide (A179): not on the page; reports upheld; the words and the stars stay as they are.
CREATE OR REPLACE FUNCTION app_review_hide(target uuid, expected integer, reason text,
  author_message text, staff_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r reviews%ROWTYPE;
  v integer;
  closed integer;
BEGIN
  IF app_role() NOT IN ('support', 'admin') OR app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  SELECT * INTO r FROM reviews WHERE id = target FOR UPDATE;
  IF NOT FOUND OR r.pool <> 'REAL' OR r.share_state = 'PRIVATE' THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  PERFORM 1 FROM review_moderation WHERE review_id = target FOR UPDATE;
  IF r.share_version <> expected THEN
    RETURN coalesce(app_review_stale(target, r.share_version), jsonb_build_object('outcome', 'stale'));
  END IF;
  IF r.share_state = 'WITHDRAWN' THEN RETURN jsonb_build_object('outcome', 'not-shared'); END IF;
  IF r.share_state NOT IN ('WAITING', 'PUBLISHED') THEN
    RETURN jsonb_build_object('outcome', 'invalid-state', 'state', r.share_state);
  END IF;
  IF reason NOT IN ('offensive', 'personal-details', 'off-topic', 'delivery', 'spam', 'other')
    OR (reason = 'other' AND (author_message IS NULL OR char_length(author_message) NOT BETWEEN 10 AND 300))
    OR (staff_note IS NOT NULL AND char_length(staff_note) > 500) THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  v := r.share_version + 1;
  UPDATE reviews SET share_state = 'NOT_PUBLISHED', hidden_reason = reason,
    hidden_message = CASE WHEN reason = 'other' THEN author_message END, share_version = v
  WHERE id = target;
  UPDATE review_reports SET closed_at = app_now(), closed_how = 'upheld', closed_by = app_user_id()
  WHERE review_id = target AND closed_at IS NULL;
  GET DIAGNOSTICS closed = ROW_COUNT;
  INSERT INTO review_moderation (review_id) VALUES (target) ON CONFLICT (review_id) DO NOTHING;
  UPDATE review_moderation SET due_at = NULL, report_due_at = NULL, report_personal = false,
    hidden_by = app_user_id(), hidden_by_name = app_actor_name(), hidden_at = app_now(),
    hidden_note = staff_note, published_words = NULL, published_words_at = NULL
  WHERE review_id = target;
  PERFORM app_review_event(target, 'hidden', v, 'staff', jsonb_build_object('reason', reason, 'reports', closed));
  RETURN jsonb_build_object('outcome', 'ok', 'version', v, 'reportsClosed', closed);
END
$$;

-- ---------------------------------------------------------------- row-level security (§17.2)

-- Messages: the system, non-demo SUPPORT and ADMIN (REAL rows, samples included), the demo admin
-- (samples and DEMO rows); nobody else. Children follow their message.
ALTER TABLE "contact_messages" ENABLE ROW LEVEL SECURITY;
CREATE POLICY contact_messages_read ON "contact_messages" FOR SELECT
  USING ((SELECT app_role()) = 'system'
    OR ((SELECT app_role()) IN ('support', 'admin') AND NOT (SELECT app_is_demo()) AND pool = 'REAL')
    OR ((SELECT app_role()) = 'admin' AND (SELECT app_is_demo()) AND (is_sample OR pool = 'DEMO')));

CREATE OR REPLACE FUNCTION app_contact_readable(target uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT EXISTS (SELECT 1 FROM contact_messages m WHERE m.id = target) $$;

ALTER TABLE "contact_message_staff" ENABLE ROW LEVEL SECURITY;
CREATE POLICY contact_message_staff_read ON "contact_message_staff" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'support', 'admin') AND app_contact_readable(message_id));
ALTER TABLE "contact_replies" ENABLE ROW LEVEL SECURITY;
CREATE POLICY contact_replies_read ON "contact_replies" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'support', 'admin') AND app_contact_readable(message_id));
ALTER TABLE "contact_notes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY contact_notes_read ON "contact_notes" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'support', 'admin') AND app_contact_readable(message_id));
ALTER TABLE "contact_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY contact_events_read ON "contact_events" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'support', 'admin') AND app_contact_readable(message_id));

-- Reviews keep F9's policies; the demo admin also reads sample reviews and those public now. New
-- rows start private (only the definer functions and the follow trigger share them).
DROP POLICY reviews_read ON "reviews";
CREATE POLICY reviews_read ON "reviews" FOR SELECT
  USING (
    (SELECT app_role()) = 'system'
    OR (user_id IS NOT NULL AND user_id = (SELECT app_user_id()))
    OR ((SELECT app_role()) IN ('support', 'admin') AND NOT (SELECT app_is_demo()) AND pool = 'REAL')
    OR ((SELECT app_role()) = 'admin' AND (SELECT app_is_demo())
      AND (pool = 'DEMO' OR is_sample OR app_review_is_public(reviews)))
  );
DROP POLICY reviews_insert ON "reviews";
CREATE POLICY reviews_insert ON "reviews" FOR INSERT
  WITH CHECK (
    app_role() = 'system' OR (
      user_id = app_user_id() AND app_role() IN ('customer', 'partner')
      AND pool = CASE WHEN app_is_demo() THEN 'DEMO' ELSE 'REAL' END
      AND status = 'PUBLISHED' AND excluded_reason IS NULL AND moderated_by IS NULL
      AND share_state = 'PRIVATE' AND share_version = 0 AND NOT is_sample
      AND app_rating_open(order_id) AND app_order_has_dish(order_id, menu_item_id)
    )
  );

-- The review side tables: staff only, following what they may read of the review.
CREATE OR REPLACE FUNCTION app_review_staff_readable(target uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT app_role() IN ('system', 'support', 'admin')
    AND EXISTS (SELECT 1 FROM reviews r WHERE r.id = target) $$;

ALTER TABLE "review_moderation" ENABLE ROW LEVEL SECURITY;
CREATE POLICY review_moderation_read ON "review_moderation" FOR SELECT USING (app_review_staff_readable(review_id));
ALTER TABLE "review_reports" ENABLE ROW LEVEL SECURITY;
CREATE POLICY review_reports_read ON "review_reports" FOR SELECT USING (app_review_staff_readable(review_id));
ALTER TABLE "review_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY review_events_read ON "review_events" FOR SELECT USING (app_review_staff_readable(review_id));

-- ---------------------------------------------------------------- grants (three roles)

REVOKE ALL ON FUNCTION contact_move_allowed(text, text), contact_messages_status_guard(),
  contact_history_immutable(), contact_replies_guard(), app_contact_staff(),
  app_contact_event(uuid, text, integer, jsonb, uuid), app_contact_stale(uuid, integer),
  app_contact_lock(uuid), app_inbox_staff(), app_contact_submit(jsonb),
  app_contact_take(uuid, integer, boolean), app_contact_release(uuid, integer),
  app_contact_assign(uuid, integer, uuid),
  app_contact_reply(uuid, integer, text, text, uuid, integer), app_contact_reply_undo(uuid),
  app_contact_reply_retry(uuid, integer), app_contact_reply_claim(uuid),
  app_contact_reply_sent(uuid, text), app_contact_reply_failed(uuid, text),
  app_contact_note(uuid, text, uuid), app_contact_close(uuid, integer, text),
  app_contact_reopen(uuid, integer, timestamp(3), integer, integer), app_contact_spam(uuid, integer),
  app_contact_not_spam(uuid, integer, timestamp(3), integer, integer), app_contact_readable(uuid),
  app_review_is_public(reviews), app_short_name(text), app_public_reviews(uuid, integer),
  app_review_event(uuid, text, integer, text, jsonb, uuid), reviews_share_follow(), reviews_share_guard(),
  app_review_author_sync(uuid, boolean, timestamp(3)), app_review_withdraw(uuid, integer),
  app_review_report(uuid, text, text, uuid, timestamp(3)), app_review_stale(uuid, integer),
  app_review_publish(uuid, text, integer), app_review_hide(uuid, integer, text, text, text),
  app_review_staff_readable(uuid)
  FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION contact_move_allowed(text, text), app_contact_staff(),
      app_inbox_staff(), app_contact_submit(jsonb),
      app_contact_take(uuid, integer, boolean), app_contact_release(uuid, integer),
      app_contact_assign(uuid, integer, uuid),
      app_contact_reply(uuid, integer, text, text, uuid, integer), app_contact_reply_undo(uuid),
      app_contact_reply_retry(uuid, integer), app_contact_reply_claim(uuid),
      app_contact_reply_sent(uuid, text), app_contact_reply_failed(uuid, text),
      app_contact_note(uuid, text, uuid), app_contact_close(uuid, integer, text),
      app_contact_reopen(uuid, integer, timestamp(3), integer, integer), app_contact_spam(uuid, integer),
      app_contact_not_spam(uuid, integer, timestamp(3), integer, integer), app_contact_readable(uuid),
      app_review_is_public(reviews), app_short_name(text), app_public_reviews(uuid, integer),
      app_review_author_sync(uuid, boolean, timestamp(3)), app_review_withdraw(uuid, integer),
      app_review_report(uuid, text, text, uuid, timestamp(3)),
      app_review_publish(uuid, text, integer), app_review_hide(uuid, integer, text, text, text),
      app_review_staff_readable(uuid)
      TO foodz_app;
    REVOKE ALL ON "contact_messages", "contact_message_staff", "contact_replies", "contact_notes",
      "contact_events", "review_moderation", "review_reports", "review_events" FROM foodz_app;
    GRANT SELECT ON "contact_messages", "contact_message_staff", "contact_replies", "contact_notes",
      "contact_events", "review_moderation", "review_reports", "review_events" TO foodz_app;
    REVOKE ALL ON SEQUENCE "contact_message_number_seq" FROM foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON "contact_messages", "contact_message_staff", "contact_replies", "contact_notes",
      "contact_events", "review_moderation", "review_reports", "review_events" FROM foodz_readonly;
    REVOKE ALL ON SEQUENCE "contact_message_number_seq" FROM foodz_readonly;
  END IF;
END
$$;
