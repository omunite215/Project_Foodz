-- F11: users and bans. One record per ban (never deleted), what each ban did, the account's
-- history, card fingerprints for staff flags, and the columns, checks and functions the ban's
-- effects need in F5, F7, F8 and F9. Every write is a SECURITY DEFINER function; the app role
-- reads these tables under row-level security and never writes them directly.

-- ---------------------------------------------------------------- columns

ALTER TABLE "users"
  ADD COLUMN "account_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "last_seen_at" TIMESTAMP(3);
CREATE INDEX "users_phone_idx" ON "users"("phone");
CREATE INDEX "users_name_search_idx" ON "users" USING GIN (foodz_unaccent(lower("name")) gin_trgm_ops);
CREATE INDEX "users_email_search_idx" ON "users" USING GIN (lower("email") gin_trgm_ops);
CREATE INDEX "users_created_at_idx" ON "users"("created_at");
CREATE INDEX "users_last_seen_at_idx" ON "users"("last_seen_at");

-- A91.5: the courier was signed out while carrying the order; staff finish it (F8 A50).
ALTER TABLE "deliveries" ADD COLUMN "courier_signed_out_at" TIMESTAMP(3);

-- X4: a banned author's ratings stop counting, apart from moderation's own hiding.
ALTER TABLE "reviews" ADD COLUMN "author_banned" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "partner_ratings" ADD COLUMN "author_banned" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "orders_delivered_by_user_idx" ON "orders"("user_id") WHERE "status" = 'DELIVERED';
CREATE INDEX "deliveries_delivered_by_partner_idx" ON "deliveries"("partner_id") WHERE "status" = 'DELIVERED';

-- A ban's cancellations have their own reason, without a staff cancel code.
ALTER TABLE "orders" DROP CONSTRAINT "orders_cancel_reason",
  ADD CONSTRAINT "orders_cancel_reason" CHECK (
    "cancel_reason" IS NULL
    OR "cancel_reason" IN ('customer', 'payment-expired', 'account-deleted', 'staff', 'kitchen-refused', 'account-banned')
  );
ALTER TABLE "orders" DROP CONSTRAINT "orders_auto_refund_reason",
  ADD CONSTRAINT "orders_auto_refund_reason" CHECK (
    "auto_refund_reason" IS NULL
    OR "auto_refund_reason" IN ('customer-cancel', 'late-payment', 'mismatch', 'staff-cancel', 'account-banned')
  );

-- X3.1: a ban takes the courier offline; F9's online session closes with the same reason.
ALTER TABLE "delivery_partners" DROP CONSTRAINT "delivery_partners_offline_reason",
  ADD CONSTRAINT "delivery_partners_offline_reason" CHECK ("offline_reason" IN (
    'self', 'no-location', 'kitchen-closed', 'other-device', 'suspended', 'signed-out',
    'demo-other-visitor', 'missed-offers', 'banned'
  ));

-- A92: a report upheld with a ban.
ALTER TABLE "support_decisions" DROP CONSTRAINT "support_decisions_action",
  ADD CONSTRAINT "support_decisions_action" CHECK ("report_action" IS NULL
    OR "report_action" IN ('none', 'warned', 'suspended', 'banned'));

-- ---------------------------------------------------------------- tables

CREATE TABLE "user_bans" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "state" TEXT NOT NULL,
  "banned_by" UUID,
  "banned_by_name" TEXT NOT NULL,
  "banned_by_role" TEXT NOT NULL,
  "reason" TEXT,
  "staff_note" TEXT,
  "source" TEXT NOT NULL,
  "source_case_id" UUID,
  "starts_at" TIMESTAMP(3),
  "ends_at" TIMESTAMP(3),
  "starts_after_delivery_id" UUID,
  "pending_cap_at" TIMESTAMP(3),
  "started_how" TEXT,
  "ended_at" TIMESTAMP(3),
  "ended_by" UUID,
  "ended_by_name" TEXT,
  "ended_by_role" TEXT,
  "how_ended" TEXT,
  "end_note" TEXT,
  "idempotency_key" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 0,
  "backfilled" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "user_bans_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_bans_state" CHECK ("state" IN ('PENDING', 'ACTIVE', 'ENDED')),
  CONSTRAINT "user_bans_source" CHECK ("source" IN ('account', 'list', 'case', 'backfill')
    AND (("source" = 'case') = ("source_case_id" IS NOT NULL))),
  CONSTRAINT "user_bans_started_how" CHECK ("started_how" IS NULL OR "started_how" IN ('now', 'delivered', 'cancelled', 'cap')),
  CONSTRAINT "user_bans_how_ended" CHECK ("how_ended" IS NULL
    OR "how_ended" IN ('LIFTED', 'EXPIRED', 'UNDONE', 'CANCELLED_BEFORE_START')),
  CONSTRAINT "user_bans_ended" CHECK (("state" = 'ENDED') = ("how_ended" IS NOT NULL AND "ended_at" IS NOT NULL)),
  CONSTRAINT "user_bans_active" CHECK ("state" <> 'ACTIVE' OR "starts_at" IS NOT NULL),
  CONSTRAINT "user_bans_pending" CHECK ("state" <> 'PENDING' OR ("starts_at" IS NULL
    AND "starts_after_delivery_id" IS NOT NULL AND "pending_cap_at" IS NOT NULL)),
  CONSTRAINT "user_bans_ends" CHECK ("ends_at" IS NULL OR "starts_at" IS NULL OR "ends_at" > "starts_at"),
  CONSTRAINT "user_bans_text" CHECK (("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500)
    AND ("staff_note" IS NULL OR char_length("staff_note") BETWEEN 1 AND 500)
    AND ("end_note" IS NULL OR char_length("end_note") BETWEEN 1 AND 500)),
  CONSTRAINT "user_bans_version" CHECK ("version" >= 0)
);
CREATE UNIQUE INDEX "user_bans_idempotency_key_key" ON "user_bans"("idempotency_key");
-- K1.1: at most one open ban (pending or active) per account.
CREATE UNIQUE INDEX "user_bans_one_open" ON "user_bans"("user_id") WHERE "state" <> 'ENDED';
CREATE INDEX "user_bans_user_idx" ON "user_bans"("user_id", "created_at");
CREATE INDEX "user_bans_banned_by_idx" ON "user_bans"("banned_by", "created_at");
CREATE INDEX "user_bans_ends_idx" ON "user_bans"("ends_at") WHERE "state" = 'ACTIVE' AND "ends_at" IS NOT NULL;
CREATE INDEX "user_bans_pending_idx" ON "user_bans"("starts_after_delivery_id") WHERE "state" = 'PENDING';
ALTER TABLE "user_bans" ADD CONSTRAINT "user_bans_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_bans" ADD CONSTRAINT "user_bans_source_case_id_fkey"
  FOREIGN KEY ("source_case_id") REFERENCES "support_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_bans" ADD CONSTRAINT "user_bans_starts_after_delivery_id_fkey"
  FOREIGN KEY ("starts_after_delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- K2.1: what staff chose for each order open at the ban.
CREATE TABLE "user_ban_orders" (
  "ban_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "choice" TEXT NOT NULL,
  "finish_note" TEXT,
  "status_at_ban" TEXT NOT NULL,
  "paid_with" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "user_ban_orders_pkey" PRIMARY KEY ("ban_id", "order_id"),
  CONSTRAINT "user_ban_orders_choice" CHECK ("choice" IN ('cancel', 'finish', 'unpaid')),
  CONSTRAINT "user_ban_orders_note" CHECK ((("choice" = 'finish') = ("finish_note" IS NOT NULL))
    AND ("finish_note" IS NULL OR char_length("finish_note") BETWEEN 1 AND 500)),
  CONSTRAINT "user_ban_orders_paid_with" CHECK ("paid_with" IN ('cash', 'card', 'sample'))
);
CREATE INDEX "user_ban_orders_order_idx" ON "user_ban_orders"("order_id");
ALTER TABLE "user_ban_orders" ADD CONSTRAINT "user_ban_orders_ban_id_fkey"
  FOREIGN KEY ("ban_id") REFERENCES "user_bans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_ban_orders" ADD CONSTRAINT "user_ban_orders_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A89: what the ban did, one row per planned effect, exactly once.
CREATE TABLE "user_ban_effects" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "ban_id" UUID NOT NULL,
  "phase" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "target_key" TEXT NOT NULL DEFAULT '',
  "state" TEXT NOT NULL DEFAULT 'pending',
  "detail" JSONB NOT NULL DEFAULT '{}',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "failure_code" TEXT,
  "planned_at" TIMESTAMP(3) NOT NULL,
  "settled_at" TIMESTAMP(3),
  CONSTRAINT "user_ban_effects_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_ban_effects_phase" CHECK ("phase" IN ('start', 'end')),
  CONSTRAINT "user_ban_effects_kind" CHECK ("kind" IN ('sessions', 'realtime', 'courier-offline',
    'offer-withdrawn', 'delivery-released', 'carried-now', 'order-cancel', 'order-bring-back', 'order-unpaid',
    'order-finish', 'cases-released', 'ratings', 'flags', 'late-orders', 'email')),
  CONSTRAINT "user_ban_effects_state" CHECK ("state" IN ('pending', 'done', 'failed', 'skipped')),
  CONSTRAINT "user_ban_effects_failure" CHECK ("failure_code" IS NULL OR char_length("failure_code") <= 80)
);
CREATE UNIQUE INDEX "user_ban_effects_once" ON "user_ban_effects"("ban_id", "phase", "kind", "target_key");
CREATE INDEX "user_ban_effects_pending_idx" ON "user_ban_effects"("planned_at") WHERE "state" = 'pending';
ALTER TABLE "user_ban_effects" ADD CONSTRAINT "user_ban_effects_ban_id_fkey"
  FOREIGN KEY ("ban_id") REFERENCES "user_bans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- K1.1's change records, widened: the account's whole staff history (bans, changes, roles, sign-outs).
CREATE TABLE "user_account_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "ban_id" UUID,
  "kind" TEXT NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" UUID,
  "actor_name" TEXT NOT NULL,
  "actor_role" TEXT NOT NULL,
  "old_ends_at" TIMESTAMP(3),
  "new_ends_at" TIMESTAMP(3),
  "old_text" TEXT,
  "new_text" TEXT,
  "note" TEXT,
  "data" JSONB NOT NULL DEFAULT '{}',
  "at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "user_account_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_account_events_kind" CHECK ("kind" IN ('banned', 'ban-pending', 'ban-started', 'ban-undone',
    'ban-lifted', 'ban-expired', 'ban-cancelled', 'ban-ends-changed', 'ban-reason-changed', 'role-changed',
    'signed-out-everywhere')),
  CONSTRAINT "user_account_events_actor" CHECK ("actor_kind" IN ('staff', 'system')),
  CONSTRAINT "user_account_events_text" CHECK (("old_text" IS NULL OR char_length("old_text") <= 500)
    AND ("new_text" IS NULL OR char_length("new_text") <= 500) AND ("note" IS NULL OR char_length("note") <= 500))
);
CREATE INDEX "user_account_events_user_idx" ON "user_account_events"("user_id", "at");
ALTER TABLE "user_account_events" ADD CONSTRAINT "user_account_events_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_account_events" ADD CONSTRAINT "user_account_events_ban_id_fkey"
  FOREIGN KEY ("ban_id") REFERENCES "user_bans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A98.2: a keyed hash of each card's Stripe fingerprint, never the fingerprint itself.
CREATE TABLE "payment_fingerprints" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "fingerprint_hash" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "first_seen_at" TIMESTAMP(3) NOT NULL,
  "last_seen_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "payment_fingerprints_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_fingerprints_source" CHECK ("source" IN ('payment', 'saved-card', 'seed')),
  CONSTRAINT "payment_fingerprints_hash" CHECK (char_length("fingerprint_hash") BETWEEN 20 AND 100)
);
CREATE UNIQUE INDEX "payment_fingerprints_user_hash_key" ON "payment_fingerprints"("user_id", "fingerprint_hash");
CREATE INDEX "payment_fingerprints_hash_idx" ON "payment_fingerprints"("fingerprint_hash");
ALTER TABLE "payment_fingerprints" ADD CONSTRAINT "payment_fingerprints_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------- guards

-- K1: a ban moves only PENDING → ACTIVE → ENDED (or PENDING → ENDED), an ended ban never
-- changes, and who set it and why never change. Applies to every writer, the owner included.
CREATE OR REPLACE FUNCTION user_bans_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public
  AS $$
BEGIN
  IF OLD.state = 'ENDED' THEN
    RAISE EXCEPTION 'an ended ban never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (
    (NEW.state = OLD.state)
    OR (OLD.state = 'PENDING' AND NEW.state = 'ACTIVE')
    OR (OLD.state = 'PENDING' AND NEW.state = 'ENDED' AND NEW.how_ended IN ('UNDONE', 'CANCELLED_BEFORE_START'))
    OR (OLD.state = 'ACTIVE' AND NEW.state = 'ENDED' AND NEW.how_ended IN ('LIFTED', 'EXPIRED', 'UNDONE'))
  ) THEN
    RAISE EXCEPTION 'a ban cannot move from % to %', OLD.state, NEW.state USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.user_id, NEW.banned_by, NEW.banned_by_name, NEW.banned_by_role, NEW.staff_note, NEW.source,
      NEW.source_case_id, NEW.idempotency_key, NEW.backfilled, NEW.created_at)
    IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.banned_by, OLD.banned_by_name, OLD.banned_by_role, OLD.staff_note,
      OLD.source, OLD.source_case_id, OLD.idempotency_key, OLD.backfilled, OLD.created_at) THEN
    RAISE EXCEPTION 'who set a ban, and why, never change' USING ERRCODE = 'check_violation';
  END IF;
  NEW.version := OLD.version + 1;
  RETURN NEW;
END
$$;

CREATE TRIGGER user_bans_guard
  BEFORE UPDATE ON "user_bans"
  FOR EACH ROW EXECUTE FUNCTION user_bans_guard();

-- K1.2: the auth library's ban columns follow the ban record and nothing else. Only the table
-- owner (the definer functions below, migrations, the seed) may change them, so neither the
-- library's own ban and unban paths nor any request can change a ban outside its record.
CREATE OR REPLACE FUNCTION users_guard_ban() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public
  AS $$
BEGIN
  IF (NEW.banned, NEW.ban_reason, NEW.ban_expires) IS DISTINCT FROM (OLD.banned, OLD.ban_reason, OLD.ban_expires)
    AND NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'MEMBER') THEN
    RAISE EXCEPTION 'permission denied: a ban changes only through its own record'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER users_guard_ban
  BEFORE UPDATE OF "banned", "ban_reason", "ban_expires" ON "users"
  FOR EACH ROW EXECUTE FUNCTION users_guard_ban();

-- ---------------------------------------------------------------- helpers

-- Who reads an account's ban rows: the platform; a real admin, anyone; real support, customers,
-- applicants and partners (never staff, U16); the demo admin, demo and sample accounts.
CREATE OR REPLACE FUNCTION app_can_read_account(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT app_role() = 'system'
      OR (app_role() = 'admin' AND NOT app_is_demo())
      OR (app_role() = 'support' AND NOT app_is_demo()
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = target AND u.role IN ('customer', 'partner')))
      OR (app_role() = 'admin' AND app_is_demo() AND app_shown_to_demo(target))
  $$;

-- A94.3: an admin who can sign in and use staff tools.
CREATE OR REPLACE FUNCTION app_is_active_admin(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = target AND u.role = 'admin' AND NOT u.is_demo AND u.deleted_at IS NULL
        AND NOT coalesce(u.banned, false) AND coalesce(u.two_factor_enabled, false)
    )
  $$;

-- X3.5: dispatch and accepting leave out a banned account and one whose ban waits for a delivery.
CREATE OR REPLACE FUNCTION app_user_blocked(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT coalesce((SELECT banned FROM users WHERE id = target), false)
      OR EXISTS (SELECT 1 FROM user_bans WHERE user_id = target AND state <> 'ENDED')
  $$;

-- The staff member acting, as the history and the ban record keep them.
CREATE OR REPLACE FUNCTION app_actor_name() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT CASE WHEN app_role() = 'system' THEN 'Foodz'
      ELSE coalesce((SELECT left(name, 120) FROM users WHERE id = app_user_id()), 'Staff member') END
  $$;

CREATE OR REPLACE FUNCTION app_account_event(target uuid, ban uuid, k text, d jsonb DEFAULT '{}',
  old_ends timestamp(3) DEFAULT NULL, new_ends timestamp(3) DEFAULT NULL, old_t text DEFAULT NULL,
  new_t text DEFAULT NULL, n text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  INSERT INTO user_account_events (user_id, ban_id, kind, actor_kind, actor_id, actor_name, actor_role,
    old_ends_at, new_ends_at, old_text, new_text, note, data, at)
  VALUES (target, ban, k, CASE WHEN app_role() = 'system' THEN 'system' ELSE 'staff' END,
    CASE WHEN app_role() = 'system' THEN NULL ELSE app_user_id() END, app_actor_name(),
    coalesce(app_role(), 'system'), old_ends, new_ends, old_t, new_t, n, coalesce(d, '{}'), app_now());
END
$$;

-- What a stale dialog is told: the newest history entry, for the race words.
CREATE OR REPLACE FUNCTION app_account_changed(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'changed',
      'version', (SELECT account_version FROM users WHERE id = target),
      'event', (SELECT jsonb_build_object('kind', e.kind, 'actorName', e.actor_name, 'actorRole', e.actor_role,
          'actorKind', e.actor_kind, 'at', e.at, 'data', e.data)
        FROM user_account_events e WHERE e.user_id = target ORDER BY e.at DESC, e.id DESC LIMIT 1))
  $$;

-- A95.1: cases a staff member holds go back to the queue when they can no longer use staff tools.
CREATE OR REPLACE FUNCTION app_release_cases_of(staff uuid) RETURNS uuid[]
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  released uuid[] := '{}';
  c uuid;
  who text := (SELECT left(name, 120) FROM users WHERE id = staff);
BEGIN
  FOR c IN
    SELECT st.case_id FROM support_case_staff st JOIN support_cases s ON s.id = st.case_id
    WHERE st.holder_id = staff AND NOT app_case_is_closed(s.status)
    ORDER BY st.case_id
  LOOP
    UPDATE support_case_staff SET holder_id = NULL, holder_name = NULL, held_since = NULL, holder_active_at = NULL
    WHERE case_id = c;
    UPDATE support_cases SET status = CASE WHEN status = 'IN_REVIEW' THEN 'SENT' ELSE status END WHERE id = c;
    INSERT INTO case_events (id, case_id, type, actor_kind, actor_id, actor_name, data, created_at)
    VALUES (gen_random_uuid(), c, 'released', 'system', NULL, NULL,
      jsonb_build_object('reason', 'staff-access-ended', 'staffId', staff, 'staffName', who), app_now());
    released := released || c;
  END LOOP;
  RETURN released;
END
$$;

-- Every sign-in this account has, the step-up time and trusted-device marks with them, and the
-- links sent before now (X1.1, X1.3).
CREATE OR REPLACE FUNCTION app_end_account_sessions(target uuid, drop_links boolean) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM sessions WHERE user_id = target;
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM verifications
  WHERE value = target::text AND (identifier LIKE 'trust-device-%' OR (drop_links AND identifier LIKE 'reset-password:%'));
  IF drop_links THEN
    UPDATE users SET email_links_valid_after = date_trunc('second', app_now()) WHERE id = target;
  END IF;
  RETURN n;
END
$$;

CREATE OR REPLACE FUNCTION app_user_locked_for_staff(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  u users%ROWTYPE;
BEGIN
  IF app_role() NOT IN ('support', 'admin') OR app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  -- The admin rule (A94.3) is decided one change at a time: every F11 write takes this lock
  -- before the account's row, so two admins banning each other can't both pass it.
  PERFORM pg_advisory_xact_lock(hashtext('foodz:account-admin-rule'));
  SELECT * INTO u FROM users WHERE id = target FOR UPDATE;
  IF NOT FOUND OR u.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF u.id = app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'self');
  END IF;
  IF app_role() = 'support' AND u.role NOT IN ('customer', 'partner') THEN
    RETURN jsonb_build_object('outcome', 'staff-needs-admin');
  END IF;
  IF u.is_demo THEN
    RETURN jsonb_build_object('outcome', 'demo');
  END IF;
  IF expected IS NOT NULL AND u.account_version <> expected THEN
    RETURN app_account_changed(target);
  END IF;
  RETURN jsonb_build_object('outcome', 'ok', 'version', u.account_version, 'role', u.role);
END
$$;

-- The read lock a ban's preview check runs under (§2.4): the same checks, nothing written.
CREATE OR REPLACE FUNCTION app_lock_account(target uuid, expected integer) RETURNS jsonb
  LANGUAGE sql SECURITY DEFINER SET search_path = public
  AS $$ SELECT app_user_locked_for_staff(target, expected) $$;

-- ---------------------------------------------------------------- starting a ban (K2)

CREATE OR REPLACE FUNCTION app_ban_user(d jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  target uuid := (d ->> 'userId')::uuid;
  key uuid := (d ->> 'key')::uuid;
  r jsonb;
  done user_bans%ROWTYPE;
  ban uuid := coalesce((d ->> 'banId')::uuid, gen_random_uuid());
  me uuid := app_user_id();
  partner uuid;
  ends timestamp(3) := (d ->> 'endsAt')::timestamp(3);
  pending_delivery uuid := (d -> 'pending' ->> 'deliveryId')::uuid;
  carried uuid := (d ->> 'carriedNowDeliveryId')::uuid;
  recent integer;
  oldest timestamp(3);
  sessions integer := 0;
  cases uuid[] := '{}';
  item jsonb;
  st text := CASE WHEN (d -> 'pending' ->> 'deliveryId') IS NULL THEN 'ACTIVE' ELSE 'PENDING' END;
  limit_per_hour constant integer := 20;
BEGIN
  SELECT * INTO done FROM user_bans WHERE idempotency_key = key;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'banId', done.id, 'state', done.state,
      'version', (SELECT account_version FROM users WHERE id = done.user_id));
  END IF;
  r := app_user_locked_for_staff(target, (d ->> 'expectedVersion')::integer);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  IF EXISTS (SELECT 1 FROM user_bans WHERE user_id = target AND state <> 'ENDED') THEN
    RETURN jsonb_build_object('outcome', 'already-banned');
  END IF;
  IF app_is_active_admin(target)
    AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND id <> target AND app_is_active_admin(id)) THEN
    RETURN jsonb_build_object('outcome', 'last-admin');
  END IF;
  -- A99.3: a stolen session can't empty the city. Counted here, not in Redis, so it holds when
  -- the cache is down.
  PERFORM pg_advisory_xact_lock(hashtext('foodz:user-ban-rate:' || me::text));
  SELECT count(*), min(created_at) INTO recent, oldest
  FROM user_bans WHERE banned_by = me AND created_at > app_now() - interval '1 hour';
  IF recent >= limit_per_hour THEN
    RETURN jsonb_build_object('outcome', 'rate-limited', 'retryAt', oldest + interval '1 hour');
  END IF;
  IF ends IS NOT NULL AND (ends <= app_now() OR ends > app_now() + interval '2 years 1 day') THEN
    RETURN jsonb_build_object('outcome', 'bad-end');
  END IF;
  SELECT id INTO partner FROM delivery_partners WHERE user_id = target;
  IF pending_delivery IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM deliveries WHERE id = pending_delivery AND partner_id = partner AND status = 'PICKED_UP') THEN
    RETURN jsonb_build_object('outcome', 'changed-facts');
  END IF;
  IF carried IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM deliveries WHERE id = carried AND partner_id = partner AND status = 'PICKED_UP') THEN
    RETURN jsonb_build_object('outcome', 'changed-facts');
  END IF;
  IF (d ->> 'sourceCaseId') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM support_cases s JOIN orders o ON o.id = s.order_id
    WHERE s.id = (d ->> 'sourceCaseId')::uuid AND s.pool = 'REAL'
      AND ((s.kind = 'ABOUT_COURIER' AND s.partner_id = partner)
        OR (s.kind = 'FROM_COURIER' AND o.user_id = target))) THEN
    RETURN jsonb_build_object('outcome', 'bad-source');
  END IF;

  INSERT INTO user_bans (id, user_id, state, banned_by, banned_by_name, banned_by_role, reason, staff_note, source,
    source_case_id, starts_at, ends_at, starts_after_delivery_id, pending_cap_at, started_how, idempotency_key, created_at)
  VALUES (ban, target, st, me, app_actor_name(), app_role(), nullif(d ->> 'reason', ''), nullif(d ->> 'staffNote', ''),
    CASE WHEN (d ->> 'sourceCaseId') IS NOT NULL THEN 'case' ELSE coalesce(d ->> 'source', 'account') END,
    (d ->> 'sourceCaseId')::uuid, CASE WHEN st = 'ACTIVE' THEN app_now() END, ends, pending_delivery,
    CASE WHEN st = 'PENDING' THEN app_now() + make_interval(mins => least(greatest(coalesce((d -> 'pending' ->> 'capMinutes')::integer, 90), 1), 90)) END,
    CASE WHEN st = 'ACTIVE' THEN 'now' END, key, app_now());

  FOR item IN SELECT * FROM jsonb_array_elements(coalesce(d -> 'orders', '[]'))
  LOOP
    IF NOT EXISTS (SELECT 1 FROM orders WHERE id = (item ->> 'orderId')::uuid AND user_id = target
      AND status::text IN ('PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'PICKED_UP')) THEN
      RAISE EXCEPTION 'order % is not open for this account', item ->> 'orderId' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO user_ban_orders (ban_id, order_id, choice, finish_note, status_at_ban, paid_with, created_at)
    VALUES (ban, (item ->> 'orderId')::uuid, item ->> 'choice', nullif(item ->> 'note', ''), item ->> 'status',
      item ->> 'paidWith', app_now());
  END LOOP;

  FOR item IN SELECT * FROM jsonb_array_elements(coalesce(d -> 'effects', '[]'))
  LOOP
    INSERT INTO user_ban_effects (ban_id, phase, kind, target_key, detail, planned_at)
    VALUES (ban, 'start', item ->> 'kind', coalesce(item ->> 'targetKey', ''), coalesce(item -> 'detail', '{}'), app_now())
    ON CONFLICT DO NOTHING;
  END LOOP;

  IF st = 'ACTIVE' THEN
    UPDATE users SET banned = true, ban_reason = nullif(d ->> 'reason', ''), ban_expires = NULL,
      account_version = account_version + 1, updated_at = app_now()
    WHERE id = target;
    sessions := app_end_account_sessions(target, true);
    cases := app_release_cases_of(target);
    IF carried IS NOT NULL THEN
      UPDATE deliveries SET courier_signed_out_at = app_now(), version = version + 1, updated_at = app_now()
      WHERE id = carried;
    END IF;
    UPDATE user_ban_effects SET state = 'done', detail = detail || jsonb_build_object('count', sessions),
      attempts = 1, settled_at = app_now()
    WHERE ban_id = ban AND phase = 'start' AND kind = 'sessions';
    UPDATE user_ban_effects SET state = CASE WHEN cardinality(cases) > 0 THEN 'done' ELSE 'skipped' END,
      detail = jsonb_build_object('caseIds', to_jsonb(cases)), attempts = 1, settled_at = app_now()
    WHERE ban_id = ban AND phase = 'start' AND kind = 'cases-released';
    PERFORM app_account_event(target, ban, 'banned', jsonb_build_object('source', d ->> 'source',
      'caseId', d ->> 'sourceCaseId', 'sessions', sessions), NULL, ends, NULL, nullif(d ->> 'reason', ''), nullif(d ->> 'staffNote', ''));
  ELSE
    UPDATE users SET account_version = account_version + 1, updated_at = app_now() WHERE id = target;
    PERFORM app_account_event(target, ban, 'ban-pending', jsonb_build_object('deliveryId', pending_delivery,
      'caseId', d ->> 'sourceCaseId'), NULL, ends, NULL, nullif(d ->> 'reason', ''), nullif(d ->> 'staffNote', ''));
  END IF;

  RETURN jsonb_build_object('outcome', 'banned', 'banId', ban, 'state', st, 'sessions', sessions,
    'caseIds', to_jsonb(cases), 'alert', recent + 1 >= 6,
    'version', (SELECT account_version FROM users WHERE id = target),
    'capAt', (SELECT pending_cap_at FROM user_bans WHERE id = ban));
END
$$;

-- K3.2: a ban that waited for a delivery starts once the order ends, or at the cap.
CREATE OR REPLACE FUNCTION app_start_pending_ban(ban uuid, how text, effects jsonb DEFAULT '[]') RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  b user_bans%ROWTYPE;
  sessions integer;
  item jsonb;
  still_carried boolean;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform starts a waiting ban' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF how NOT IN ('delivered', 'cancelled', 'cap') THEN
    RAISE EXCEPTION 'unknown start' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO b FROM user_bans WHERE id = ban;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('foodz:account-admin-rule'));
  PERFORM 1 FROM users WHERE id = b.user_id FOR UPDATE;
  SELECT * INTO b FROM user_bans WHERE id = ban FOR UPDATE;
  IF b.state <> 'PENDING' THEN
    RETURN jsonb_build_object('outcome', 'not-pending', 'state', b.state);
  END IF;
  IF how = 'cap' AND app_now() < b.pending_cap_at THEN
    RETURN jsonb_build_object('outcome', 'not-yet', 'capAt', b.pending_cap_at);
  END IF;
  SELECT status = 'PICKED_UP' INTO still_carried FROM deliveries WHERE id = b.starts_after_delivery_id;
  IF how <> 'cap' AND coalesce(still_carried, false) THEN
    RETURN jsonb_build_object('outcome', 'not-yet', 'capAt', b.pending_cap_at);
  END IF;
  UPDATE user_bans SET state = 'ACTIVE', starts_at = app_now(), started_how = how,
    ends_at = CASE WHEN ends_at IS NOT NULL AND ends_at <= app_now() THEN app_now() + interval '1 minute' ELSE ends_at END
  WHERE id = ban;
  UPDATE users SET banned = true, ban_reason = b.reason, ban_expires = NULL, account_version = account_version + 1,
    updated_at = app_now()
  WHERE id = b.user_id;
  sessions := app_end_account_sessions(b.user_id, true);
  IF coalesce(still_carried, false) THEN
    UPDATE deliveries SET courier_signed_out_at = app_now(), version = version + 1, updated_at = app_now()
    WHERE id = b.starts_after_delivery_id;
  END IF;
  FOR item IN SELECT * FROM jsonb_array_elements(coalesce(effects, '[]'))
  LOOP
    INSERT INTO user_ban_effects (ban_id, phase, kind, target_key, detail, planned_at)
    VALUES (ban, 'start', item ->> 'kind', coalesce(item ->> 'targetKey', ''), coalesce(item -> 'detail', '{}'), app_now())
    ON CONFLICT DO NOTHING;
  END LOOP;
  UPDATE user_ban_effects SET state = 'done', detail = detail || jsonb_build_object('count', sessions),
    attempts = 1, settled_at = app_now()
  WHERE ban_id = ban AND phase = 'start' AND kind = 'sessions';
  PERFORM app_account_event(b.user_id, ban, 'ban-started', jsonb_build_object('how', how, 'sessions', sessions,
    'deliveryId', b.starts_after_delivery_id));
  RETURN jsonb_build_object('outcome', 'started', 'banId', ban, 'userId', b.user_id, 'sessions', sessions,
    'carried', coalesce(still_carried, false));
END
$$;

-- ---------------------------------------------------------------- ending a ban (K4)

CREATE OR REPLACE FUNCTION app_close_ban(ban uuid, how text, note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  b user_bans%ROWTYPE;
  k text := CASE how WHEN 'LIFTED' THEN 'ban-lifted' WHEN 'EXPIRED' THEN 'ban-expired' WHEN 'UNDONE' THEN 'ban-undone'
    ELSE 'ban-cancelled' END;
BEGIN
  SELECT * INTO b FROM user_bans WHERE id = ban;
  UPDATE user_bans
  SET state = 'ENDED', ended_at = app_now(), how_ended = how, end_note = nullif(note, ''),
      ended_by = CASE WHEN app_role() = 'system' THEN NULL ELSE app_user_id() END,
      ended_by_name = app_actor_name(), ended_by_role = coalesce(app_role(), 'system')
  WHERE id = ban;
  IF b.state = 'ACTIVE' THEN
    UPDATE users SET banned = false, ban_reason = NULL, ban_expires = NULL, account_version = account_version + 1,
      updated_at = app_now()
    WHERE id = b.user_id;
  ELSE
    UPDATE users SET account_version = account_version + 1, updated_at = app_now() WHERE id = b.user_id;
  END IF;
  PERFORM app_account_event(b.user_id, ban, k, jsonb_build_object('wasActive', b.state = 'ACTIVE',
    'minutes', floor(extract(epoch FROM app_now() - b.created_at) / 60)), NULL, NULL, NULL, NULL, nullif(note, ''));
  RETURN jsonb_build_object('outcome', 'ended', 'banId', ban, 'userId', b.user_id, 'how', how,
    'wasActive', b.state = 'ACTIVE', 'version', (SELECT account_version FROM users WHERE id = b.user_id));
END
$$;

-- The ban's row and the account's, locked in that order, with the dialog's version checked.
CREATE OR REPLACE FUNCTION app_ban_for_staff(ban uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  target uuid := (SELECT user_id FROM user_bans WHERE id = ban);
  r jsonb;
  b user_bans%ROWTYPE;
BEGIN
  IF target IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  r := app_user_locked_for_staff(target, expected);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  SELECT * INTO b FROM user_bans WHERE id = ban FOR UPDATE;
  IF b.state = 'ENDED' THEN
    RETURN app_account_changed(target) || jsonb_build_object('outcome', 'not-banned');
  END IF;
  RETURN r || jsonb_build_object('state', b.state, 'bannedBy', b.banned_by, 'createdAt', b.created_at,
    'userId', target);
END
$$;

-- A93.1: whoever banned may undo within the window (10 minutes; a test knob may only shorten it).
CREATE OR REPLACE FUNCTION app_undo_ban(ban uuid, expected integer, window_minutes integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb := app_ban_for_staff(ban, expected);
BEGIN
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  IF (r ->> 'bannedBy')::uuid IS DISTINCT FROM app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'not-yours');
  END IF;
  IF app_now() >= (r ->> 'createdAt')::timestamp(3) + make_interval(mins => least(greatest(coalesce(window_minutes, 10), 0), 10)) THEN
    RETURN jsonb_build_object('outcome', 'window-over');
  END IF;
  RETURN app_close_ban(ban, 'UNDONE', NULL);
END
$$;

-- A91.4: a ban still waiting for a delivery is cancelled by whoever set it, or an admin.
CREATE OR REPLACE FUNCTION app_cancel_pending_ban(ban uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb := app_ban_for_staff(ban, expected);
BEGIN
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  IF r ->> 'state' <> 'PENDING' THEN
    RETURN jsonb_build_object('outcome', 'not-pending');
  END IF;
  IF (r ->> 'bannedBy')::uuid IS DISTINCT FROM app_user_id() AND app_role() <> 'admin' THEN
    RETURN jsonb_build_object('outcome', 'not-yours');
  END IF;
  RETURN app_close_ban(ban, 'CANCELLED_BEFORE_START', NULL);
END
$$;

-- A93.2: an admin lifts a ban.
CREATE OR REPLACE FUNCTION app_lift_ban(ban uuid, expected integer, note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
BEGIN
  IF app_role() <> 'admin' OR app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'lift-needs-admin');
  END IF;
  r := app_ban_for_staff(ban, expected);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  IF r ->> 'state' <> 'ACTIVE' THEN
    RETURN jsonb_build_object('outcome', 'not-started');
  END IF;
  RETURN app_close_ban(ban, 'LIFTED', note);
END
$$;

-- K4.1: the end date passed. `version` is the ban's when the sleeper was scheduled; a ban changed
-- since is left to its newer sleeper.
CREATE OR REPLACE FUNCTION app_expire_ban(ban uuid, expected_version integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  b user_bans%ROWTYPE;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform ends a ban on its own' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO b FROM user_bans WHERE id = ban;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('foodz:account-admin-rule'));
  PERFORM 1 FROM users WHERE id = b.user_id FOR UPDATE;
  SELECT * INTO b FROM user_bans WHERE id = ban FOR UPDATE;
  IF b.state <> 'ACTIVE' OR b.ends_at IS NULL OR b.ends_at > app_now()
    OR (expected_version IS NOT NULL AND b.version <> expected_version) THEN
    RETURN jsonb_build_object('outcome', 'not-due', 'state', b.state);
  END IF;
  RETURN app_close_ban(ban, 'EXPIRED', NULL);
END
$$;

-- K4.2: at sign-in, a ban whose end has passed is ended here first, through the same record.
CREATE OR REPLACE FUNCTION app_expire_ban_if_due(target uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  ban uuid;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform ends a ban on its own' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id INTO ban FROM user_bans
  WHERE user_id = target AND state = 'ACTIVE' AND ends_at IS NOT NULL AND ends_at <= app_now();
  IF ban IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not-due');
  END IF;
  RETURN app_expire_ban(ban, NULL);
END
$$;

-- K5: an admin changes the end date or the reason of an active ban.
CREATE OR REPLACE FUNCTION app_change_ban(ban uuid, expected integer, d jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  b user_bans%ROWTYPE;
  new_reason text := nullif(d ->> 'reason', '');
  new_ends timestamp(3) := (d ->> 'endsAt')::timestamp(3);
  reason_changed boolean;
  ends_changed boolean;
BEGIN
  IF app_role() <> 'admin' OR app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  r := app_ban_for_staff(ban, expected);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  SELECT * INTO b FROM user_bans WHERE id = ban;
  IF b.state <> 'ACTIVE' THEN
    RETURN jsonb_build_object('outcome', 'not-started');
  END IF;
  IF new_ends IS NOT NULL AND (new_ends <= app_now() OR new_ends > app_now() + interval '2 years 1 day') THEN
    RETURN jsonb_build_object('outcome', 'bad-end');
  END IF;
  reason_changed := new_reason IS DISTINCT FROM b.reason;
  ends_changed := new_ends IS DISTINCT FROM b.ends_at;
  IF NOT reason_changed AND NOT ends_changed THEN
    RETURN jsonb_build_object('outcome', 'nothing-changed');
  END IF;
  UPDATE user_bans SET reason = new_reason, ends_at = new_ends WHERE id = ban;
  UPDATE users SET ban_reason = new_reason, account_version = account_version + 1, updated_at = app_now()
  WHERE id = b.user_id;
  IF ends_changed THEN
    PERFORM app_account_event(b.user_id, ban, 'ban-ends-changed', '{}', b.ends_at, new_ends, NULL, NULL,
      nullif(d ->> 'note', ''));
  END IF;
  IF reason_changed THEN
    PERFORM app_account_event(b.user_id, ban, 'ban-reason-changed', '{}', NULL, NULL, b.reason, new_reason,
      CASE WHEN ends_changed THEN NULL ELSE nullif(d ->> 'note', '') END);
  END IF;
  RETURN jsonb_build_object('outcome', 'changed-ban', 'banId', ban, 'userId', b.user_id,
    'endsChanged', ends_changed, 'reasonChanged', reason_changed,
    'banVersion', (SELECT version FROM user_bans WHERE id = ban),
    'version', (SELECT account_version FROM users WHERE id = b.user_id));
END
$$;

-- ---------------------------------------------------------------- other staff tools

-- A96: sign an account out everywhere without a ban; never while a courier carries an order.
CREATE OR REPLACE FUNCTION app_sign_out_everywhere(target uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb := app_user_locked_for_staff(target, expected);
  carrying text;
  partner uuid;
  online boolean;
  n integer;
BEGIN
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  SELECT p.id, p.is_online INTO partner, online FROM delivery_partners p WHERE p.user_id = target;
  SELECT o.number INTO carrying
  FROM deliveries d JOIN orders o ON o.id = d.order_id
  WHERE d.partner_id = partner AND d.status = 'PICKED_UP'
  LIMIT 1;
  IF carrying IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'courier-busy', 'orderNumber', carrying);
  END IF;
  n := app_end_account_sessions(target, false);
  UPDATE users SET account_version = account_version + 1, updated_at = app_now() WHERE id = target;
  PERFORM app_account_event(target, NULL, 'signed-out-everywhere', jsonb_build_object('sessions', n));
  RETURN jsonb_build_object('outcome', 'signed-out', 'sessions', n, 'partnerId', partner,
    'online', coalesce(online, false), 'version', (SELECT account_version FROM users WHERE id = target));
END
$$;

-- A97: an admin changes the role of an existing account.
CREATE OR REPLACE FUNCTION app_change_role(target uuid, from_role text, to_role text, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  u users%ROWTYPE;
  busy text;
  n integer;
  cases uuid[] := '{}';
BEGIN
  IF app_role() <> 'admin' OR app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF to_role NOT IN ('customer', 'kitchen', 'support', 'content_editor', 'admin') THEN
    RAISE EXCEPTION 'unknown role' USING ERRCODE = 'check_violation';
  END IF;
  r := app_user_locked_for_staff(target, expected);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  SELECT * INTO u FROM users WHERE id = target;
  IF u.role <> from_role THEN
    RETURN app_account_changed(target);
  END IF;
  IF u.role = to_role THEN
    RETURN jsonb_build_object('outcome', 'role-refused', 'why', 'same-role');
  END IF;
  IF coalesce(u.banned, false) OR EXISTS (SELECT 1 FROM user_bans WHERE user_id = target AND state <> 'ENDED') THEN
    RETURN jsonb_build_object('outcome', 'role-refused', 'why', 'banned');
  END IF;
  IF u.role = 'partner' OR EXISTS (SELECT 1 FROM delivery_partners WHERE user_id = target) THEN
    RETURN jsonb_build_object('outcome', 'role-refused', 'why', 'partner');
  END IF;
  SELECT number INTO busy FROM orders
  WHERE user_id = target AND status::text IN ('PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'PICKED_UP')
  ORDER BY created_at LIMIT 1;
  IF busy IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'role-refused', 'why', 'order-in-progress', 'orderNumber', busy);
  END IF;
  IF app_is_active_admin(target) AND to_role <> 'admin'
    AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND id <> target AND app_is_active_admin(id)) THEN
    RETURN jsonb_build_object('outcome', 'last-admin');
  END IF;
  UPDATE users SET role = to_role, account_version = account_version + 1, updated_at = app_now() WHERE id = target;
  n := app_end_account_sessions(target, false);
  IF from_role IN ('support', 'admin') AND to_role NOT IN ('support', 'admin') THEN
    cases := app_release_cases_of(target);
  END IF;
  PERFORM app_account_event(target, NULL, 'role-changed', jsonb_build_object('from', from_role, 'to', to_role,
    'sessions', n, 'caseIds', to_jsonb(cases)));
  RETURN jsonb_build_object('outcome', 'role-changed', 'from', from_role, 'to', to_role, 'sessions', n,
    'caseIds', to_jsonb(cases), 'version', (SELECT account_version FROM users WHERE id = target));
END
$$;

-- ---------------------------------------------------------------- the platform's steps

CREATE OR REPLACE FUNCTION app_plan_ban_effect(ban uuid, ph text, k text, tk text, det jsonb)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  found_id uuid;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform plans effects' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO user_ban_effects AS e (ban_id, phase, kind, target_key, detail, planned_at)
  VALUES (ban, ph, k, coalesce(tk, ''), coalesce(det, '{}'), app_now())
  ON CONFLICT DO NOTHING
  RETURNING e.id INTO found_id;
  IF found_id IS NULL THEN
    SELECT e.id INTO found_id FROM user_ban_effects e
    WHERE e.ban_id = ban AND e.phase = ph AND e.kind = k AND e.target_key = coalesce(tk, '');
  END IF;
  RETURN found_id;
END
$$;

CREATE OR REPLACE FUNCTION app_ban_effect_settle(effect uuid, new_state text, det jsonb, failure text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform settles effects' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE user_ban_effects e
  SET state = new_state, detail = e.detail || coalesce(det, '{}'),
      failure_code = left(failure, 80), attempts = e.attempts + 1, settled_at = app_now()
  WHERE e.id = effect;
END
$$;

-- X2.4: an open order the ban didn't list (it raced the ban, or a waiting ban starts later) is
-- recorded with "Cancel it" before its effect runs.
CREATE OR REPLACE FUNCTION app_add_ban_order(ban uuid, target uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  o orders%ROWTYPE;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform records a ban''s orders' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT o2.* INTO o FROM orders o2 JOIN user_bans b ON b.user_id = o2.user_id
  WHERE o2.id = target AND b.id = ban AND b.state <> 'ENDED'
    AND o2.status::text IN ('PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'PICKED_UP');
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO user_ban_orders (ban_id, order_id, choice, finish_note, status_at_ban, paid_with, created_at)
  VALUES (ban, o.id, CASE WHEN o.status = 'PENDING_PAYMENT' THEN 'unpaid' ELSE 'cancel' END, NULL, o.status::text,
    CASE WHEN o.number LIKE 'S%' THEN 'sample' WHEN o.payment_method = 'CARD' THEN 'card' ELSE 'cash' END, app_now())
  ON CONFLICT DO NOTHING;
END
$$;

-- A98: accounts sharing a phone or a card fingerprint with this one, whose flags a ban changes.
CREATE OR REPLACE FUNCTION app_accounts_sharing(target uuid) RETURNS TABLE (account_id uuid, staff boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT DISTINCT u.id, u.role NOT IN ('customer', 'partner') FROM users u
  WHERE u.id <> target AND u.deleted_at IS NULL AND (
    (u.phone IS NOT NULL AND u.phone = (SELECT x.phone FROM users x WHERE x.id = target))
    OR u.id IN (SELECT q.user_id FROM payment_fingerprints p
      JOIN payment_fingerprints q ON q.fingerprint_hash = p.fingerprint_hash AND q.user_id <> p.user_id
      WHERE p.user_id = target));
END
$$;

-- S1.2: what the ban screen shows, after the right password or Google's own proof.
CREATE OR REPLACE FUNCTION app_ban_screen(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT CASE WHEN app_role() = 'system' THEN (
      SELECT jsonb_build_object('banId', b.id, 'since', b.starts_at, 'until', b.ends_at, 'reason', b.reason, 'role', u.role)
      FROM user_bans b JOIN users u ON u.id = b.user_id
      WHERE b.user_id = target AND b.state = 'ACTIVE'
    ) END
  $$;

CREATE OR REPLACE FUNCTION app_record_card_fingerprint(target uuid, hash text, src text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform records card fingerprints' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO payment_fingerprints (user_id, fingerprint_hash, source, first_seen_at, last_seen_at)
  VALUES (target, hash, src, app_now(), app_now())
  ON CONFLICT (user_id, fingerprint_hash) DO UPDATE SET last_seen_at = app_now();
END
$$;

-- X4.1: a banned author's ratings stop counting, and count again when the ban ends.
CREATE OR REPLACE FUNCTION app_set_author_ratings(target uuid, hide boolean) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  dishes uuid[];
  partners uuid[];
  n integer;
  m integer;
  x uuid;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform sets ratings aside' USING ERRCODE = 'insufficient_privilege';
  END IF;
  WITH changed AS (
    UPDATE reviews SET author_banned = hide WHERE user_id = target AND author_banned IS DISTINCT FROM hide
    RETURNING menu_item_id
  )
  SELECT coalesce(array_agg(DISTINCT menu_item_id), '{}'), count(*) INTO dishes, n FROM changed;
  WITH changed AS (
    UPDATE partner_ratings SET author_banned = hide WHERE user_id = target AND author_banned IS DISTINCT FROM hide
    RETURNING partner_id
  )
  SELECT coalesce(array_agg(DISTINCT partner_id), '{}'), count(*) INTO partners, m FROM changed;
  FOREACH x IN ARRAY dishes LOOP
    PERFORM app_recalc_dish_rating(x);
  END LOOP;
  FOREACH x IN ARRAY partners LOOP
    PERFORM app_recalc_partner_rating(x);
  END LOOP;
  RETURN jsonb_build_object('count', n + m, 'dishIds', to_jsonb(dishes), 'partnerIds', to_jsonb(partners));
END
$$;

-- ---------------------------------------------------------------- reads for staff

-- A86.4: accounts matching a search, through the base table's indexes, with the caller's row rules.
CREATE OR REPLACE FUNCTION app_user_search(d jsonb) RETURNS TABLE (user_id uuid, match text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  v_name text := d ->> 'nameLike';
  v_email text := d ->> 'emailLike';
  v_phone text := d ->> 'phone';
  v_order text := d ->> 'orderNumber';
  v_id uuid := (d ->> 'id')::uuid;
BEGIN
  IF app_role() NOT IN ('support', 'admin', 'system') THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH hits AS (
    SELECT u.id, 'name'::text AS how FROM users u
    WHERE v_name IS NOT NULL AND foodz_unaccent(lower(u.name)) LIKE v_name ESCAPE '\'
    UNION ALL
    SELECT u.id, 'email' FROM users u WHERE v_email IS NOT NULL AND lower(u.email) LIKE v_email ESCAPE '\'
    UNION ALL
    SELECT u.id, 'phone' FROM users u WHERE v_phone IS NOT NULL AND u.phone = v_phone
    UNION ALL
    SELECT o.user_id, 'order' FROM orders o WHERE v_order IS NOT NULL AND o.number = v_order AND o.user_id IS NOT NULL
    UNION ALL
    SELECT u.id, 'id' FROM users u WHERE v_id IS NOT NULL AND u.id = v_id
  )
  SELECT DISTINCT ON (h.id) h.id, h.how
  FROM hits h JOIN users u ON u.id = h.id
  WHERE u.deleted_at IS NULL
    AND (app_role() = 'system'
      OR (app_role() = 'admin' AND NOT app_is_demo())
      OR (app_role() = 'support' AND NOT app_is_demo() AND u.role IN ('customer', 'partner'))
      OR (app_role() = 'admin' AND app_is_demo() AND app_shown_to_demo(u.id) AND h.how IN ('name', 'email', 'id')))
  ORDER BY h.id, CASE h.how WHEN 'order' THEN 0 WHEN 'phone' THEN 1 WHEN 'id' THEN 2 ELSE 3 END;
END
$$;

-- A98: accounts that share a phone or a card fingerprint with an account under an active ban. The
-- other account follows the masking rule: the demo admin reads a real person's name masked and
-- gets no link to them.
CREATE OR REPLACE FUNCTION app_user_flags(ids uuid[]) RETURNS TABLE (user_id uuid, kind text, other_id uuid,
  other_name text, other_banned_at timestamp(3), other_is_staff boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    (SELECT u.id, 'shared-phone'::text, CASE WHEN app_masks_owner(b.id) THEN NULL ELSE b.id END,
      CASE WHEN app_masks_owner(b.id) THEN mask_name(b.name) ELSE b.name END, ub.starts_at,
      b.role NOT IN ('customer', 'partner')
    FROM users u
    JOIN users b ON b.phone = u.phone AND b.id <> u.id
    JOIN user_bans ub ON ub.user_id = b.id AND ub.state = 'ACTIVE'
    WHERE u.id = ANY (ids) AND u.phone IS NOT NULL AND app_role() IN ('support', 'admin', 'system'))
    UNION ALL
    (SELECT DISTINCT ON (p.user_id, q.user_id) p.user_id, 'shared-card'::text,
      CASE WHEN app_masks_owner(b.id) THEN NULL ELSE b.id END,
      CASE WHEN app_masks_owner(b.id) THEN mask_name(b.name) ELSE b.name END, ub.starts_at,
      b.role NOT IN ('customer', 'partner')
    FROM payment_fingerprints p
    JOIN payment_fingerprints q ON q.fingerprint_hash = p.fingerprint_hash AND q.user_id <> p.user_id
    JOIN users b ON b.id = q.user_id
    JOIN user_bans ub ON ub.user_id = b.id AND ub.state = 'ACTIVE'
    WHERE p.user_id = ANY (ids) AND app_role() IN ('support', 'admin', 'system'))
  $$;

CREATE OR REPLACE FUNCTION app_flagged_user_ids(kind text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT DISTINCT u.id FROM users u
    JOIN users b ON b.phone = u.phone AND b.id <> u.id
    JOIN user_bans ub ON ub.user_id = b.id AND ub.state = 'ACTIVE'
    WHERE kind = 'shared-phone' AND u.phone IS NOT NULL AND app_role() IN ('support', 'admin', 'system')
    UNION
    SELECT DISTINCT p.user_id FROM payment_fingerprints p
    JOIN payment_fingerprints q ON q.fingerprint_hash = p.fingerprint_hash AND q.user_id <> p.user_id
    JOIN user_bans ub ON ub.user_id = q.user_id AND ub.state = 'ACTIVE'
    WHERE kind = 'shared-card' AND app_role() IN ('support', 'admin', 'system')
  $$;

-- The list and the page header (A86, A87): one row per account the caller may see, real people
-- masked for the demo admin.
CREATE VIEW user_account_directory WITH (security_barrier = true) AS
SELECT
  u.id,
  CASE WHEN m.masked THEN mask_name(u.name) ELSE u.name END AS name,
  CASE WHEN m.masked THEN mask_email(u.email) ELSE u.email END AS email,
  CASE WHEN m.masked THEN NULL ELSE u.phone END AS phone,
  u.role,
  dp.id AS partner_id,
  dp.status::text AS partner_status,
  u.is_demo,
  u.is_sample,
  u.email_verified,
  coalesce(u.two_factor_enabled, false) AS two_factor_enabled,
  u.created_at,
  u.last_seen_at,
  u.account_version,
  b.id AS ban_id,
  b.state AS ban_state,
  b.starts_at AS ban_starts_at,
  b.ends_at AS ban_ends_at,
  b.banned_by AS ban_banned_by,
  b.created_at AS ban_created_at,
  b.pending_cap_at AS ban_cap_at,
  bo.id AS ban_order_id,
  bo.number AS ban_order_number,
  (SELECT count(*) FROM orders o WHERE o.user_id = u.id AND o.status = 'DELIVERED')::integer AS delivered_orders,
  CASE WHEN dp.id IS NULL THEN NULL
    ELSE (SELECT count(*) FROM deliveries d WHERE d.partner_id = dp.id AND d.status = 'DELIVERED')::integer END AS deliveries,
  (SELECT count(*) FROM support_case_staff st JOIN support_cases s ON s.id = st.case_id
    WHERE st.holder_id = u.id AND NOT app_case_is_closed(s.status))::integer AS cases_held,
  m.masked
FROM users u
CROSS JOIN LATERAL (SELECT app_masks_owner(u.id) AS masked) m
LEFT JOIN delivery_partners dp ON dp.user_id = u.id
LEFT JOIN user_bans b ON b.user_id = u.id AND b.state <> 'ENDED'
LEFT JOIN deliveries bd ON bd.id = b.starts_after_delivery_id
LEFT JOIN orders bo ON bo.id = bd.order_id
WHERE u.deleted_at IS NULL
  AND ((SELECT app_role()) IN ('system', 'admin')
    OR ((SELECT app_role()) = 'support' AND NOT (SELECT app_is_demo()) AND u.role IN ('customer', 'partner')));

-- Ban rows, with the texts and staff names hidden from the demo admin on real people.
CREATE VIEW user_ban_directory WITH (security_barrier = true) AS
SELECT
  b.id, b.user_id, b.state, b.banned_by, b.source, b.starts_at, b.ends_at, b.starts_after_delivery_id,
  b.pending_cap_at, b.started_how, b.ended_at, b.ended_by, b.how_ended, b.version, b.backfilled, b.created_at,
  CASE WHEN m.masked THEN NULL ELSE b.banned_by_name END AS banned_by_name,
  b.banned_by_role,
  CASE WHEN m.masked THEN NULL ELSE b.reason END AS reason,
  CASE WHEN m.masked THEN NULL ELSE b.staff_note END AS staff_note,
  CASE WHEN m.masked THEN NULL ELSE b.source_case_id END AS source_case_id,
  CASE WHEN m.masked THEN NULL ELSE b.ended_by_name END AS ended_by_name,
  b.ended_by_role,
  CASE WHEN m.masked THEN NULL ELSE b.end_note END AS end_note,
  m.masked
FROM user_bans b
JOIN users u ON u.id = b.user_id
CROSS JOIN LATERAL (SELECT app_masks_owner(b.user_id) AS masked) m
WHERE u.deleted_at IS NULL
  AND ((SELECT app_role()) IN ('system', 'admin')
    OR ((SELECT app_role()) = 'support' AND NOT (SELECT app_is_demo()) AND u.role IN ('customer', 'partner')));

CREATE VIEW user_ban_effect_directory WITH (security_barrier = true) AS
SELECT e.id, e.ban_id, b.user_id, e.phase, e.kind, e.target_key, e.state,
  CASE WHEN m.masked THEN '{}'::jsonb ELSE e.detail END AS detail,
  e.failure_code, e.planned_at, e.settled_at, m.masked
FROM user_ban_effects e
JOIN user_bans b ON b.id = e.ban_id
JOIN users u ON u.id = b.user_id
CROSS JOIN LATERAL (SELECT app_masks_owner(b.user_id) AS masked) m
WHERE u.deleted_at IS NULL
  AND ((SELECT app_role()) IN ('system', 'admin')
    OR ((SELECT app_role()) = 'support' AND NOT (SELECT app_is_demo()) AND u.role IN ('customer', 'partner')));

CREATE VIEW user_account_event_directory WITH (security_barrier = true) AS
SELECT e.id, e.user_id, e.ban_id, e.kind, e.actor_kind, e.actor_role, e.old_ends_at, e.new_ends_at, e.at,
  CASE WHEN m.masked THEN NULL ELSE e.actor_name END AS actor_name,
  CASE WHEN m.masked THEN NULL ELSE e.old_text END AS old_text,
  CASE WHEN m.masked THEN NULL ELSE e.new_text END AS new_text,
  CASE WHEN m.masked THEN NULL ELSE e.note END AS note,
  CASE WHEN m.masked THEN '{}'::jsonb ELSE e.data END AS data,
  m.masked
FROM user_account_events e
JOIN users u ON u.id = e.user_id
CROSS JOIN LATERAL (SELECT app_masks_owner(e.user_id) AS masked) m
WHERE u.deleted_at IS NULL
  AND ((SELECT app_role()) IN ('system', 'admin')
    OR ((SELECT app_role()) = 'support' AND NOT (SELECT app_is_demo()) AND u.role IN ('customer', 'partner')));

-- ---------------------------------------------------------------- F7 and F8 functions, renewed

-- F7 W6.1 and W12 with F11's rule: a banned account, or one whose ban waits, is never offered or assigned.
CREATE OR REPLACE FUNCTION delivery_offers_guard_write() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public
  AS $$
DECLARE
  changed text[];
BEGIN
  IF app_role() = 'system'
    OR pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'MEMBER') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF NOT app_is_dispatcher() THEN
    RAISE EXCEPTION 'permission denied: % may not change offers', app_role()
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'PENDING' AND NEW.kind = 'staff' AND NEW.offered_by = app_user_id()
      AND NEW.seen_at IS NULL AND NEW.pressed_at IS NULL AND NEW.responded_at IS NULL
      AND NEW.expires_at <= app_now() + interval '61 seconds'
      AND EXISTS (
        SELECT 1
        FROM deliveries d
        JOIN orders o ON o.id = d.order_id
        JOIN delivery_partners p ON p.id = NEW.partner_id
        JOIN users u ON u.id = p.user_id
        WHERE d.id = NEW.delivery_id
          AND NEW.pay_cents = o.delivery_fee_cents + o.tip_cents
          AND NEW.tip_cents = o.tip_cents
          AND p.status = 'APPROVED' AND p.is_online AND NOT app_user_blocked(u.id)
          AND u.is_demo = (d.pool = 'DEMO')
      ) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'permission denied: staff send only their own open offers' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'permission denied: offers are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT coalesce(array_agg(n.key), '{}') INTO changed
  FROM jsonb_each(to_jsonb(NEW)) n
  WHERE n.value IS DISTINCT FROM (to_jsonb(OLD) -> n.key);
  IF OLD.status = 'PENDING' AND NEW.status::text = 'WITHDRAWN' AND NEW.ended_reason = 'withdrawn-staff'
    AND changed <@ ARRAY['status', 'ended_reason', 'responded_at'] THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'permission denied: staff only withdraw an open offer' USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE OR REPLACE FUNCTION app_accept_offer(target uuid, grace_seconds integer DEFAULT 2) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_partner_id();
  offer_delivery uuid;
  o delivery_offers%ROWTYPE;
  d deliveries%ROWTYPE;
  order_number text;
  order_status text;
  partner_ok boolean;
  busy text;
  waited timestamp(3);
BEGIN
  grace_seconds := least(greatest(coalesce(grace_seconds, 2), 0), 5);
  IF me IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  SELECT f.delivery_id INTO offer_delivery FROM delivery_offers f WHERE f.id = target AND f.partner_id = me;
  IF offer_delivery IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  SELECT * INTO d FROM deliveries WHERE id = offer_delivery FOR UPDATE;
  SELECT * INTO o FROM delivery_offers WHERE id = target FOR UPDATE;
  SELECT number, status::text INTO order_number, order_status FROM orders WHERE id = d.order_id;

  IF o.status = 'ACCEPTED' THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'deliveryId', d.id, 'orderId', d.order_id,
      'orderNumber', order_number, 'version', d.version);
  END IF;
  IF o.status <> 'PENDING' THEN
    RETURN jsonb_build_object('outcome', 'gone', 'why', app_offer_gone_why(o.ended_reason));
  END IF;
  IF app_now() > o.expires_at + make_interval(secs => grace_seconds) THEN
    UPDATE delivery_offers SET responded_at = coalesce(responded_at, app_now()) WHERE id = target;
    RETURN jsonb_build_object('outcome', 'gone', 'why', 'expired');
  END IF;
  IF order_status <> 'READY' OR d.status <> 'SEARCHING' THEN
    RETURN jsonb_build_object('outcome', 'gone', 'why', 'order-changed');
  END IF;

  -- F11 X3.5: a ban, or one waiting for a delivery, is checked again at accept time.
  SELECT p.status = 'APPROVED' AND p.is_online AND NOT app_user_blocked(u.id), p.waiting_since
    INTO partner_ok, waited
  FROM delivery_partners p JOIN users u ON u.id = p.user_id
  WHERE p.id = me
  FOR UPDATE OF p;
  IF NOT partner_ok THEN
    RETURN jsonb_build_object('outcome', 'not-offerable', 'why', 'offline');
  END IF;
  SELECT o2.number INTO busy
  FROM deliveries d2 JOIN orders o2 ON o2.id = d2.order_id
  WHERE d2.partner_id = me AND d2.status IN ('ASSIGNED', 'AT_RESTAURANT', 'PICKED_UP')
  LIMIT 1;
  IF busy IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'busy', 'orderNumber', busy);
  END IF;

  UPDATE delivery_offers
  SET status = 'ACCEPTED', ended_reason = 'accepted', responded_at = app_now()
  WHERE id = target;
  UPDATE delivery_offers
  SET status = 'WITHDRAWN', ended_reason = 'taken', responded_at = app_now()
  WHERE delivery_offers.delivery_id = d.id AND status = 'PENDING';
  UPDATE deliveries
  SET status = 'ASSIGNED', partner_id = me, assigned_at = app_now(),
      partner_fee_cents = o.pay_cents, tip_cents = o.tip_cents, partner_waiting_since = waited,
      ready_to_assigned_seconds = CASE
        WHEN d.ready_at IS NULL THEN NULL
        ELSE greatest(0, extract(epoch FROM app_now() - d.ready_at))::integer
      END,
      version = d.version + 1, updated_at = app_now()
  WHERE id = d.id;
  UPDATE delivery_partners
  SET missed_in_row = 0, unseen_in_row = 0, released_kind = NULL, released_order_number = NULL,
      released_at = NULL
  WHERE id = me;
  INSERT INTO order_events (id, order_id, type, actor_id, data, created_at)
  VALUES (gen_random_uuid(), d.order_id, 'courier-assigned', app_user_id(),
    jsonb_build_object('partnerId', me, 'offerId', target, 'pickupM', o.pickup_m, 'kind', o.kind),
    app_now());
  RETURN jsonb_build_object('outcome', 'accepted', 'deliveryId', d.id, 'orderId', d.order_id,
    'orderNumber', order_number, 'version', d.version + 1);
END
$$;

-- F8 A50 with F11's cases: a courier signed out by a ban (A91.5), or an order a ban let finish
-- (A90.1), is handed over by staff at once.
CREATE OR REPLACE FUNCTION app_ban_hand_over_now(d deliveries) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT d.courier_signed_out_at IS NOT NULL
      OR EXISTS (SELECT 1 FROM user_ban_orders bo JOIN user_bans b ON b.id = bo.ban_id
        WHERE bo.order_id = d.order_id AND bo.choice = 'finish' AND b.state <> 'ENDED')
  $$;

CREATE OR REPLACE FUNCTION app_staff_confirm_handover(target uuid, expected_version integer, reason text,
  cash_collected boolean DEFAULT false, wait_seconds integer DEFAULT 300, note text DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  d deliveries%ROWTYPE;
  o orders%ROWTYPE;
  cash integer;
  stuck boolean;
BEGIN
  wait_seconds := 300;
  IF NOT app_is_dispatcher() THEN
    RAISE EXCEPTION 'permission denied: only support and admin confirm a hand-over' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF reason NOT IN ('customer-confirmed', 'left-as-asked', 'code-checked', 'other', 'courier-app-down') THEN
    RAISE EXCEPTION 'unknown reason' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO d FROM deliveries WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  SELECT * INTO o FROM orders WHERE id = d.order_id FOR UPDATE;
  IF d.version <> expected_version OR d.status <> 'PICKED_UP' THEN
    RETURN jsonb_build_object('outcome', 'changed', 'status', d.status, 'version', d.version);
  END IF;
  stuck := d.otp_locked_at IS NOT NULL
    OR (d.no_answer_since IS NOT NULL AND app_now() >= d.no_answer_since + make_interval(secs => wait_seconds))
    OR app_ban_hand_over_now(d);
  IF app_role() = 'support' AND NOT stuck THEN
    RETURN jsonb_build_object('outcome', 'not-stuck');
  END IF;
  IF o.payment_method = 'CASH' AND o.payment_status = 'UNPAID' AND NOT coalesce(cash_collected, false) THEN
    RETURN jsonb_build_object('outcome', 'cash-required');
  END IF;
  cash := CASE WHEN o.payment_method = 'CASH' AND o.payment_status = 'UNPAID' THEN o.total_cents ELSE 0 END;
  PERFORM app_finish_delivery(d.id, CASE WHEN stuck THEN 'staff-confirmed' ELSE 'admin-override' END);
  UPDATE orders
  SET status = 'DELIVERED', delivered_at = app_now(),
      payment_status = CASE WHEN cash > 0 THEN 'PAID'::"PaymentStatus" ELSE payment_status END,
      version = o.version + 1, updated_at = app_now()
  WHERE id = o.id;
  INSERT INTO order_events (id, order_id, type, from_status, to_status, actor_id, data, created_at)
  VALUES (gen_random_uuid(), o.id, 'delivered', 'PICKED_UP', 'DELIVERED', app_user_id(),
    jsonb_build_object('actor', 'staff', 'by', app_staff_by(), 'reason', reason, 'cashCollectedCents', CASE WHEN cash > 0 THEN cash END,
      'note', note),
    app_now());
  INSERT INTO order_events (id, order_id, type, actor_id, data, created_at)
  VALUES (gen_random_uuid(), o.id, 'handover-confirmed', app_user_id(),
    jsonb_build_object('partnerId', d.partner_id, 'reason', reason, 'by', app_staff_by()), app_now());
  RETURN jsonb_build_object('outcome', 'delivered', 'deliveryId', d.id, 'orderId', o.id, 'orderNumber', o.number,
    'partnerId', d.partner_id, 'payCents', d.partner_fee_cents, 'tipCents', d.tip_cents, 'cashCents', cash,
    'version', d.version + 1, 'how', CASE WHEN stuck THEN 'staff-confirmed' ELSE 'admin-override' END);
END
$$;

CREATE OR REPLACE FUNCTION app_staff_cancel_unreachable(target uuid, expected_version integer, note text DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  d deliveries%ROWTYPE;
  o orders%ROWTYPE;
  refundable boolean;
  stuck boolean;
BEGIN
  IF NOT app_is_dispatcher() THEN
    RAISE EXCEPTION 'permission denied: only support and admin cancel a delivery' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO d FROM deliveries WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  SELECT * INTO o FROM orders WHERE id = d.order_id FOR UPDATE;
  IF d.version <> expected_version OR d.status <> 'PICKED_UP' OR o.status <> 'PICKED_UP' THEN
    RETURN jsonb_build_object('outcome', 'changed', 'status', d.status, 'version', d.version);
  END IF;
  stuck := d.otp_locked_at IS NOT NULL OR d.problem_kind IS NOT NULL
    OR (d.no_answer_since IS NOT NULL AND app_now() >= d.no_answer_since + interval '300 seconds')
    OR d.courier_signed_out_at IS NOT NULL;
  IF app_role() = 'support' AND NOT stuck THEN
    RETURN jsonb_build_object('outcome', 'not-stuck');
  END IF;
  refundable := o.payment_method = 'CARD'
    AND o.payment_status IN ('PAID', 'PARTIALLY_REFUNDED')
    AND o.stripe_payment_intent_id IS NOT NULL
    AND o.total_cents > o.refunded_cents;
  UPDATE deliveries
  SET status = 'CANCELLED', no_answer_since = NULL, version = d.version + 1, updated_at = app_now()
  WHERE id = d.id;
  IF d.partner_id IS NOT NULL THEN
    UPDATE delivery_partners SET waiting_since = app_now() WHERE id = d.partner_id;
  END IF;
  UPDATE orders
  SET status = 'CANCELLED', cancelled_at = app_now(), cancel_reason = 'staff',
      cancel_code = 'customer-unreachable',
      auto_refund_reason = CASE WHEN refundable THEN 'staff-cancel' ELSE auto_refund_reason END,
      version = o.version + 1, updated_at = app_now()
  WHERE id = o.id;
  INSERT INTO order_events (id, order_id, type, from_status, to_status, actor_id, data, created_at)
  VALUES (gen_random_uuid(), o.id, 'cancelled', 'PICKED_UP', 'CANCELLED', app_user_id(),
    jsonb_build_object('actor', 'staff', 'by', app_staff_by(), 'reason', 'customer-unreachable', 'note', note,
      'refundAnnounced', refundable),
    app_now());
  RETURN jsonb_build_object('outcome', 'cancelled', 'deliveryId', d.id, 'orderId', o.id, 'orderNumber', o.number,
    'partnerId', d.partner_id, 'version', d.version + 1, 'paidByCard', refundable);
END
$$;

-- A90.1 "Cancel it" for a picked-up order: F8's bring-back for the ban's own reason. `by` is the
-- staff member who banned ({name, role}), recorded on the timeline.
CREATE OR REPLACE FUNCTION app_ban_bring_back(target uuid, ban uuid, by_staff jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  d deliveries%ROWTYPE;
  o orders%ROWTYPE;
  refundable boolean;
BEGIN
  IF app_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'permission denied: only the platform runs a ban''s cancellations' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO o FROM orders WHERE id = target;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM user_ban_orders WHERE ban_id = ban AND order_id = target) THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  SELECT * INTO d FROM deliveries WHERE order_id = target FOR UPDATE;
  SELECT * INTO o FROM orders WHERE id = target FOR UPDATE;
  IF o.status = 'CANCELLED' THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'orderId', o.id, 'orderNumber', o.number);
  END IF;
  IF d.id IS NULL OR d.status <> 'PICKED_UP' OR o.status <> 'PICKED_UP' THEN
    RETURN jsonb_build_object('outcome', 'changed', 'status', o.status);
  END IF;
  refundable := o.payment_method = 'CARD'
    AND o.payment_status IN ('PAID', 'PARTIALLY_REFUNDED')
    AND o.stripe_payment_intent_id IS NOT NULL
    AND o.total_cents > o.refunded_cents;
  UPDATE deliveries
  SET status = 'CANCELLED', no_answer_since = NULL, version = d.version + 1, updated_at = app_now()
  WHERE id = d.id;
  IF d.partner_id IS NOT NULL THEN
    UPDATE delivery_partners SET waiting_since = app_now() WHERE id = d.partner_id;
  END IF;
  UPDATE orders
  SET status = 'CANCELLED', cancelled_at = app_now(), cancel_reason = 'account-banned', cancel_code = NULL,
      auto_refund_reason = CASE WHEN refundable THEN 'account-banned' ELSE auto_refund_reason END,
      version = o.version + 1, updated_at = app_now()
  WHERE id = o.id;
  INSERT INTO order_events (id, order_id, type, from_status, to_status, actor_id, data, created_at)
  VALUES (gen_random_uuid(), o.id, 'cancelled', 'PICKED_UP', 'CANCELLED', NULL,
    jsonb_build_object('actor', 'staff', 'by', by_staff, 'reason', 'account-banned', 'banId', ban,
      'refundAnnounced', refundable),
    app_now());
  RETURN jsonb_build_object('outcome', 'cancelled', 'deliveryId', d.id, 'orderId', o.id, 'orderNumber', o.number,
    'partnerId', d.partner_id, 'version', d.version + 1, 'paidByCard', refundable,
    'refundCents', CASE WHEN refundable THEN o.total_cents - o.refunded_cents ELSE 0 END);
END
$$;

-- A92: the report decision records the ban (F10's decision row is written first, in the same
-- transaction).
CREATE OR REPLACE FUNCTION app_mark_report_banned(c uuid, ban uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF NOT app_is_case_staff() THEN
    RAISE EXCEPTION 'permission denied: only support and admin decide reports' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The ban must be the one this case started.
  IF NOT EXISTS (SELECT 1 FROM user_bans WHERE id = ban AND source_case_id = c) THEN
    RAISE EXCEPTION 'the ban is not from this case' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE support_decisions SET report_action = 'banned'
  WHERE case_id = c AND kind = 'courier-report' AND outcome = 'upheld' AND report_action = 'none';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the report is not upheld' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO case_events (id, case_id, type, actor_kind, actor_id, actor_name, data, created_at)
  VALUES (gen_random_uuid(), c, 'banned', 'staff', app_user_id(), app_actor_name(), jsonb_build_object('banId', ban),
    app_now());
END
$$;

-- F9 V3 with F11's exclusion (X4.1).
CREATE OR REPLACE FUNCTION app_recalc_dish_rating(target uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  m record;
  n integer;
  s bigint;
BEGIN
  SELECT rating_base_avg, rating_base_count INTO m FROM menu_items WHERE id = target FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), coalesce(sum(rating), 0) INTO n, s
  FROM reviews WHERE menu_item_id = target AND status = 'PUBLISHED' AND pool = 'REAL' AND NOT author_banned;
  UPDATE menu_items
  SET rating_count = m.rating_base_count + n,
      rating_avg = CASE WHEN m.rating_base_count + n = 0 THEN 0
        ELSE ((m.rating_base_avg * m.rating_base_count + s) / (m.rating_base_count + n))::double precision END
  WHERE id = target;
END
$$;

CREATE OR REPLACE FUNCTION app_recalc_partner_rating(target uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  p record;
  n integer;
  s bigint;
BEGIN
  SELECT dp.rating_base_avg, dp.rating_base_count, CASE WHEN u.is_demo THEN 'DEMO' ELSE 'REAL' END AS pool
    INTO p
  FROM delivery_partners dp JOIN users u ON u.id = dp.user_id
  WHERE dp.id = target
  FOR NO KEY UPDATE OF dp;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), coalesce(sum(rating), 0) INTO n, s
  FROM partner_ratings WHERE partner_id = target AND status = 'PUBLISHED' AND pool = p.pool AND NOT author_banned;
  UPDATE delivery_partners
  SET rating_count = p.rating_base_count + n,
      rating_avg = CASE WHEN p.rating_base_count + n = 0 THEN 0
        ELSE ((p.rating_base_avg * p.rating_base_count + s) / (p.rating_base_count + n))::double precision END
  WHERE id = target;
END
$$;

-- ---------------------------------------------------------------- the bans that already exist (K1.3)

INSERT INTO user_bans (user_id, state, banned_by, banned_by_name, banned_by_role, reason, source, starts_at, ends_at,
  started_how, idempotency_key, backfilled, created_at)
SELECT u.id, 'ACTIVE', NULL, 'Unknown', 'admin', nullif(left(btrim(u.ban_reason), 500), ''), 'backfill', u.updated_at,
  CASE WHEN u.ban_expires > u.updated_at THEN u.ban_expires END, 'now', gen_random_uuid(), true, u.updated_at
FROM users u
WHERE coalesce(u.banned, false)
  AND NOT EXISTS (SELECT 1 FROM user_bans b WHERE b.user_id = u.id AND b.state <> 'ENDED');
UPDATE users SET ban_expires = NULL WHERE ban_expires IS NOT NULL;

-- ---------------------------------------------------------------- row-level security

ALTER TABLE "user_bans" ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_bans_read ON "user_bans" FOR SELECT USING (app_can_read_account(user_id));
ALTER TABLE "user_ban_orders" ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_ban_orders_read ON "user_ban_orders" FOR SELECT USING (ban_id IN (SELECT id FROM user_bans));
ALTER TABLE "user_ban_effects" ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_ban_effects_read ON "user_ban_effects" FOR SELECT USING (ban_id IN (SELECT id FROM user_bans));
ALTER TABLE "user_account_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_account_events_read ON "user_account_events" FOR SELECT USING (app_can_read_account(user_id));
ALTER TABLE "payment_fingerprints" ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_fingerprints_read ON "payment_fingerprints" FOR SELECT USING ((SELECT app_role()) = 'system');

-- ---------------------------------------------------------------- grants (three roles)

REVOKE ALL ON FUNCTION user_bans_guard(), users_guard_ban(), app_can_read_account(uuid), app_is_active_admin(uuid),
  app_user_blocked(uuid), app_actor_name(), app_account_event(uuid, uuid, text, jsonb, timestamp(3), timestamp(3), text, text, text),
  app_account_changed(uuid), app_release_cases_of(uuid), app_end_account_sessions(uuid, boolean),
  app_user_locked_for_staff(uuid, integer), app_lock_account(uuid, integer), app_ban_user(jsonb),
  app_start_pending_ban(uuid, text, jsonb), app_close_ban(uuid, text, text), app_ban_for_staff(uuid, integer),
  app_undo_ban(uuid, integer, integer), app_cancel_pending_ban(uuid, integer), app_lift_ban(uuid, integer, text),
  app_expire_ban(uuid, integer), app_expire_ban_if_due(uuid), app_change_ban(uuid, integer, jsonb),
  app_sign_out_everywhere(uuid, integer), app_change_role(uuid, text, text, integer),
  app_plan_ban_effect(uuid, text, text, text, jsonb), app_ban_effect_settle(uuid, text, jsonb, text),
  app_ban_screen(uuid), app_record_card_fingerprint(uuid, text, text), app_set_author_ratings(uuid, boolean),
  app_user_search(jsonb), app_user_flags(uuid[]), app_flagged_user_ids(text), app_ban_hand_over_now(deliveries),
  app_ban_bring_back(uuid, uuid, jsonb), app_mark_report_banned(uuid, uuid), app_add_ban_order(uuid, uuid),
  app_accounts_sharing(uuid)
  FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_can_read_account(uuid), app_is_active_admin(uuid), app_user_blocked(uuid),
      app_lock_account(uuid, integer), app_ban_user(jsonb), app_start_pending_ban(uuid, text, jsonb),
      app_undo_ban(uuid, integer, integer), app_cancel_pending_ban(uuid, integer), app_lift_ban(uuid, integer, text),
      app_expire_ban(uuid, integer), app_expire_ban_if_due(uuid), app_change_ban(uuid, integer, jsonb),
      app_sign_out_everywhere(uuid, integer), app_change_role(uuid, text, text, integer),
      app_plan_ban_effect(uuid, text, text, text, jsonb), app_ban_effect_settle(uuid, text, jsonb, text),
      app_ban_screen(uuid), app_record_card_fingerprint(uuid, text, text), app_set_author_ratings(uuid, boolean),
      app_user_search(jsonb), app_user_flags(uuid[]), app_flagged_user_ids(text), app_ban_bring_back(uuid, uuid, jsonb),
      app_mark_report_banned(uuid, uuid), app_add_ban_order(uuid, uuid), app_accounts_sharing(uuid)
      TO foodz_app;
    -- F10's pure status check, which the account directory and its queries call.
    GRANT EXECUTE ON FUNCTION app_case_is_closed(text) TO foodz_app;
    REVOKE ALL ON "user_bans", "user_ban_orders", "user_ban_effects", "user_account_events", "payment_fingerprints",
      user_account_directory, user_ban_directory, user_ban_effect_directory, user_account_event_directory FROM foodz_app;
    GRANT SELECT ON "user_bans", "user_ban_orders", "user_ban_effects", "user_account_events",
      user_account_directory, user_ban_directory, user_ban_effect_directory, user_account_event_directory TO foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON "user_bans", "user_ban_orders", "user_ban_effects", "user_account_events", "payment_fingerprints",
      user_account_directory, user_ban_directory, user_ban_effect_directory, user_account_event_directory FROM foodz_readonly;
  END IF;
END
$$;
