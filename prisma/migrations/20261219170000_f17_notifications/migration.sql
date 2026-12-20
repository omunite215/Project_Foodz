-- F17: the notification center core (brief §4; contract §2.1-§2.4, §21). Notices gain the inbox
-- they belong to and their settings category; settings, the email log and the bounced-address
-- list are new. Every new table has row-level security; foodz_readonly gets nothing.

-- ---------------------------------------------------------------- notifications

ALTER TABLE "notifications"
  ADD COLUMN "audience" text,
  ADD COLUMN "category" text,
  ADD COLUMN "also_emailed" boolean NOT NULL DEFAULT false,
  ADD COLUMN "dedupe_key" text;

-- The inbox, from the type (lib/notifications/kinds.ts): partner kinds, the two staff case
-- kinds, and everyone else's.
UPDATE "notifications" SET "audience" = CASE
  WHEN "type" IN (
    'partner.application-received', 'partner.sent-back', 'partner.approved', 'partner.rejected',
    'partner.reopened', 'partner.suspended', 'partner.reinstated', 'partner.offline-no-location',
    'partner.offline-kitchen-closed', 'partner.offline-missed-offers', 'earnings.cash-recorded',
    'earnings.adjusted', 'earnings.payout-recorded', 'support.report-closed', 'support.warning'
  ) THEN 'partner'
  WHEN "type" IN ('support.assigned', 'support.taken-over') THEN 'staff'
  ELSE 'customer'
END;

UPDATE "notifications" SET "category" = CASE
  WHEN "type" IN ('order.accepted', 'order.ready', 'order.picked-up', 'order.almost-here',
    'order.courier-at-door', 'order.delivered', 'order.cancelled', 'order.receipt',
    'order.receipt-late') THEN 'orders'
  WHEN "type" IN ('order.refunded', 'order.late-refund', 'order.mismatch-refund',
    'credit.removed') THEN 'refunds'
  WHEN "type" = 'order.rate-reminder' THEN 'rating-reminders'
  WHEN "type" LIKE 'help.%' THEN 'help'
  WHEN "type" LIKE 'partner.%' THEN 'partner-account'
  WHEN "type" LIKE 'earnings.%' THEN 'money'
  WHEN "type" IN ('support.report-closed', 'support.warning') THEN 'support'
  WHEN "type" IN ('support.assigned', 'support.taken-over') THEN 'cases'
  ELSE 'general'
END;

ALTER TABLE "notifications"
  ALTER COLUMN "audience" SET NOT NULL,
  ALTER COLUMN "category" SET NOT NULL,
  ADD CONSTRAINT "notifications_audience_check"
    CHECK ("audience" IN ('customer', 'partner', 'staff', 'account')),
  ADD CONSTRAINT "notifications_dedupe_key_length" CHECK (char_length("dedupe_key") <= 120);

-- Paging (newest first, ties by id), the purge, and one notice per dedupe key.
CREATE INDEX "notifications_user_id_created_at_id_idx"
  ON "notifications" ("user_id", "created_at" DESC, "id" DESC);
CREATE INDEX "notifications_created_at_id_idx" ON "notifications" ("created_at", "id");
CREATE UNIQUE INDEX "notifications_user_id_dedupe_key_key"
  ON "notifications" ("user_id", "dedupe_key") WHERE "dedupe_key" IS NOT NULL;

-- The shipped policy let SUPPORT and ADMIN read anyone's notices. Now each account reads,
-- marks and deletes its own (the platform any); staff transactions may still insert a notice
-- for someone else (notifyIn), without RETURNING.
DROP POLICY notifications_access ON "notifications";
CREATE POLICY notifications_select ON "notifications" FOR SELECT
  USING (user_id = app_user_id() OR app_role() = 'system');
CREATE POLICY notifications_insert ON "notifications" FOR INSERT
  WITH CHECK (user_id = app_user_id() OR app_is_support());
CREATE POLICY notifications_update ON "notifications" FOR UPDATE
  USING (user_id = app_user_id() OR app_role() = 'system')
  WITH CHECK (user_id = app_user_id() OR app_role() = 'system');
CREATE POLICY notifications_delete ON "notifications" FOR DELETE
  USING (user_id = app_user_id() OR app_role() = 'system');

-- ---------------------------------------------------------------- notification_settings

-- Only changed rows are stored; absent means the default. The CHECK lists the switchable rows
-- of lib/notifications/categories.ts (a unit test keeps the two the same).
CREATE TABLE "notification_settings" (
  "user_id" uuid NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
  "audience" text NOT NULL,
  "category" text NOT NULL,
  "channel" text NOT NULL,
  "on" boolean NOT NULL,
  "how" text NOT NULL,
  "changed_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("user_id", "audience", "category", "channel"),
  CONSTRAINT "notification_settings_how_check"
    CHECK ("how" IN ('settings', 'form', 'unsubscribe', 'one-click')),
  CONSTRAINT "notification_settings_row_check" CHECK (
    ("audience", "category", "channel") IN (
      ('customer', 'rating-reminders', 'app'),
      ('customer', 'offers', 'email'),
      ('partner', 'weekly-statement', 'email'),
      ('partner', 'support', 'email')
    )
  )
);

ALTER TABLE "notification_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_settings_select ON "notification_settings" FOR SELECT
  USING (user_id = app_user_id() OR app_role() = 'system');
-- The demo accounts are read-only in the database too.
CREATE POLICY notification_settings_insert ON "notification_settings" FOR INSERT
  WITH CHECK ((user_id = app_user_id() AND NOT app_is_demo()) OR app_role() = 'system');
CREATE POLICY notification_settings_update ON "notification_settings" FOR UPDATE
  USING ((user_id = app_user_id() AND NOT app_is_demo()) OR app_role() = 'system')
  WITH CHECK ((user_id = app_user_id() AND NOT app_is_demo()) OR app_role() = 'system');
CREATE POLICY notification_settings_delete ON "notification_settings" FOR DELETE
  USING (user_id = app_user_id() OR app_role() = 'system');

-- ---------------------------------------------------------------- email_log

-- One row per email to an account, written only by deliverEmail. Never a body, a link, a token
-- or an address: `masked_to` is the first letter and the domain.
CREATE TABLE "email_log" (
  "id" uuid PRIMARY KEY,
  "user_id" uuid NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "category" text NOT NULL,
  "subject" text NOT NULL,
  "masked_to" text NOT NULL,
  "status" text NOT NULL DEFAULT 'QUEUED',
  "not_sent_reason" text,
  "queued_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sent_at" timestamp(3),
  "provider_message_id" text,
  "attempts" integer NOT NULL DEFAULT 0,
  "ref_kind" text,
  "ref_id" text,
  "idempotency_key" text NOT NULL,
  CONSTRAINT "email_log_status_check" CHECK ("status" IN ('QUEUED', 'SENT', 'NOT_SENT')),
  CONSTRAINT "email_log_reason_check" CHECK (
    ("status" = 'NOT_SENT') = ("not_sent_reason" IS NOT NULL)
    AND ("not_sent_reason" IS NULL OR "not_sent_reason" IN (
      'deleted', 'demo', 'banned', 'not-staff', 'role', 'not-sent', 'switched-off',
      'unconfirmed', 'suppressed', 'refused', 'stopped'))
  ),
  CONSTRAINT "email_log_subject_length" CHECK (char_length("subject") <= 200),
  CONSTRAINT "email_log_ref_length" CHECK (char_length("ref_id") <= 80),
  CONSTRAINT "email_log_provider_length" CHECK (char_length("provider_message_id") <= 200),
  CONSTRAINT "email_log_attempts_check" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX "email_log_idempotency_key_key" ON "email_log" ("idempotency_key");
CREATE INDEX "email_log_user_id_queued_at_idx" ON "email_log" ("user_id", "queued_at" DESC);
CREATE INDEX "email_log_queued_at_id_idx" ON "email_log" ("queued_at", "id");

ALTER TABLE "email_log" ENABLE ROW LEVEL SECURITY;
CREATE POLICY email_log_select ON "email_log" FOR SELECT
  USING (user_id = app_user_id() OR app_role() = 'system');
CREATE POLICY email_log_insert ON "email_log" FOR INSERT
  WITH CHECK (app_role() = 'system');
CREATE POLICY email_log_update ON "email_log" FOR UPDATE
  USING (app_role() = 'system') WITH CHECK (app_role() = 'system');
CREATE POLICY email_log_delete ON "email_log" FOR DELETE
  USING (user_id = app_user_id() OR app_role() = 'system');

-- ---------------------------------------------------------------- email_suppressions

-- Addresses that bounced for good, as a keyed hash (EMAIL_ADDRESS_HASH_KEY): no address and no
-- account, so the mark outlives the account. The platform only.
CREATE TABLE "email_suppressions" (
  "address_hash" bytea PRIMARY KEY,
  "reason" text NOT NULL,
  "first_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reports" integer NOT NULL DEFAULT 1,
  CONSTRAINT "email_suppressions_reason_check" CHECK ("reason" IN ('hard-bounce')),
  CONSTRAINT "email_suppressions_hash_length" CHECK (octet_length("address_hash") = 32)
);

ALTER TABLE "email_suppressions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY email_suppressions_system ON "email_suppressions"
  USING (app_role() = 'system') WITH CHECK (app_role() = 'system');

-- ---------------------------------------------------------------- grants

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    -- Words are never rewritten: only the read time and the emailed flag change.
    REVOKE UPDATE ON "notifications" FROM foodz_app;
    GRANT UPDATE ("read_at", "also_emailed") ON "notifications" TO foodz_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "notification_settings", "email_log",
      "email_suppressions" TO foodz_app;
    REVOKE TRUNCATE, REFERENCES, TRIGGER ON "notification_settings", "email_log",
      "email_suppressions" FROM foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON "notification_settings", "email_log", "email_suppressions" FROM foodz_readonly;
  END IF;
END
$$;
