-- F10: support. Refund requests and store credit, reports about and from couriers, the staff
-- queue and its decisions, Stripe refunds recorded once (contract §1–§13).
--
-- Every row a customer or a courier may read holds only what they may see: holders, staff names
-- and staff notes live in staff-only side tables, because row-level security can't hide a
-- column. The app role reads these tables and writes none of them: every write goes through the
-- SECURITY DEFINER functions below, which check the caller, the state, the version and the money
-- under row locks (lock order: delivery, order, case, coupon).

-- ---------------------------------------------------------------- the old, unused tables

-- Nothing ever wrote them, and their one-reason, one-decision shape doesn't fit per-dish lines or a
-- decision the customer mustn't read (contract §13.1, lead decision 2).
DROP TABLE "refund_requests";
DROP TABLE "partner_reports";
DROP TYPE "RefundReason";
DROP TYPE "RefundStatus";
DROP TYPE "ReportStatus";
DROP TYPE "ReportAction";

-- ---------------------------------------------------------------- helpers

-- Real support staff and admins (never the demo admin).
CREATE OR REPLACE FUNCTION app_is_case_staff() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT app_role() IN ('support', 'admin') AND NOT app_is_demo() $$;

-- Which staff see a row of this pool: real staff the real pool, the demo admin the demo pool.
CREATE OR REPLACE FUNCTION app_staff_sees_pool(p text) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT app_role() = 'system'
      OR (app_role() IN ('support', 'admin') AND NOT app_is_demo() AND p = 'REAL')
      OR (app_role() = 'admin' AND app_is_demo() AND p = 'DEMO')
  $$;

CREATE OR REPLACE FUNCTION app_caller_pool() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT CASE WHEN app_is_demo() THEN 'DEMO' ELSE 'REAL' END $$;

-- ---------------------------------------------------------------- cases

CREATE SEQUENCE "support_case_number_seq" START WITH 501;

CREATE TABLE "support_cases" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "number" BIGINT NOT NULL DEFAULT nextval('support_case_number_seq'),
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SENT',
  "outcome" TEXT,
  "order_id" UUID NOT NULL,
  "customer_id" UUID,
  "partner_id" UUID,
  "filed_by" TEXT NOT NULL,
  "reasons" TEXT[] NOT NULL DEFAULT '{}',
  "asked_cents" INTEGER,
  "paid_with" TEXT NOT NULL,
  "photo_count" INTEGER NOT NULL DEFAULT 0,
  "urgent" BOOLEAN NOT NULL DEFAULT false,
  "due_minutes" INTEGER NOT NULL,
  "amber_minutes" INTEGER NOT NULL,
  "clock_started_at" TIMESTAMP(3) NOT NULL,
  "due_at" TIMESTAMP(3),
  "paused_reason" TEXT,
  "reviewed_at" TIMESTAMP(3),
  "money_state" TEXT,
  "sent_at" TIMESTAMP(3) NOT NULL,
  "decided_at" TIMESTAMP(3),
  "closed_at" TIMESTAMP(3),
  "photos_deleted_at" TIMESTAMP(3),
  "version" INTEGER NOT NULL DEFAULT 0,
  "pool" TEXT NOT NULL DEFAULT 'REAL',
  "idempotency_key" UUID NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "support_cases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_cases_kind" CHECK ("kind" IN ('REFUND', 'ORDER_HELP', 'ABOUT_COURIER', 'FROM_COURIER')),
  CONSTRAINT "support_cases_status" CHECK ("status" IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD',
    'APPROVED', 'PART_APPROVED', 'REJECTED', 'UPHELD', 'DISMISSED', 'CLOSED', 'CLOSED_NO_REPLY', 'WITHDRAWN')),
  CONSTRAINT "support_cases_outcome" CHECK ("outcome" IS NULL OR "outcome" IN ('nothing-owed', 'dispute-lost',
    'account-deleted', 'cancelled', 'cant-cancel', 'answered', 'order-moved', 'closed')),
  CONSTRAINT "support_cases_filed_by" CHECK ("filed_by" IN ('customer', 'partner', 'staff')),
  CONSTRAINT "support_cases_paid_with" CHECK ("paid_with" IN ('cash', 'card', 'sample', 'demo')),
  CONSTRAINT "support_cases_paused" CHECK ("paused_reason" IS NULL OR "paused_reason" IN ('needs-info', 'on-hold')),
  CONSTRAINT "support_cases_money" CHECK ("money_state" IS NULL OR "money_state" IN ('pending', 'refunded',
    'failed', 'credited', 'credit-instead', 'sample')),
  CONSTRAINT "support_cases_pool" CHECK ("pool" IN ('REAL', 'DEMO')),
  CONSTRAINT "support_cases_counts" CHECK ("photo_count" BETWEEN 0 AND 9 AND "due_minutes" > 0
    AND "amber_minutes" >= 0 AND ("asked_cents" IS NULL OR "asked_cents" >= 0) AND "version" >= 0),
  CONSTRAINT "support_cases_parties" CHECK (
    ("kind" = 'FROM_COURIER' AND "customer_id" IS NULL AND "partner_id" IS NOT NULL)
    OR ("kind" = 'ABOUT_COURIER' AND "partner_id" IS NOT NULL)
    OR "kind" IN ('REFUND', 'ORDER_HELP'))
);
CREATE UNIQUE INDEX "support_cases_number_key" ON "support_cases"("number");
CREATE UNIQUE INDEX "support_cases_idempotency_key_key" ON "support_cases"("idempotency_key");
CREATE INDEX "support_cases_pool_status_due_idx" ON "support_cases"("pool", "status", "due_at");
CREATE INDEX "support_cases_order_idx" ON "support_cases"("order_id");
CREATE INDEX "support_cases_customer_idx" ON "support_cases"("customer_id", "sent_at");
CREATE INDEX "support_cases_partner_idx" ON "support_cases"("partner_id", "kind", "sent_at");
ALTER TABLE "support_cases" ADD CONSTRAINT "support_cases_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "support_cases" ADD CONSTRAINT "support_cases_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "support_cases" ADD CONSTRAINT "support_cases_partner_id_fkey"
  FOREIGN KEY ("partner_id") REFERENCES "delivery_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Who holds a case, and the other facts only staff read.
CREATE TABLE "support_case_staff" (
  "case_id" UUID NOT NULL,
  "holder_id" UUID,
  "holder_name" TEXT,
  "held_since" TIMESTAMP(3),
  "holder_active_at" TIMESTAMP(3),
  "needs_admin" BOOLEAN NOT NULL DEFAULT false,
  "needs_admin_at" TIMESTAMP(3),
  "customer_replied_at" TIMESTAMP(3),
  "filed_by_staff_id" UUID,
  "filed_by_staff_name" TEXT,
  CONSTRAINT "support_case_staff_pkey" PRIMARY KEY ("case_id")
);
ALTER TABLE "support_case_staff" ADD CONSTRAINT "support_case_staff_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "case_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "case_id" UUID NOT NULL,
  "type" TEXT NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" UUID,
  "actor_name" TEXT,
  "data" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "case_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "case_events_actor" CHECK ("actor_kind" IN ('customer', 'partner', 'staff', 'system', 'demo-bot'))
);
CREATE INDEX "case_events_case_idx" ON "case_events"("case_id", "created_at");
ALTER TABLE "case_events" ADD CONSTRAINT "case_events_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "case_messages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "case_id" UUID NOT NULL,
  "author" TEXT NOT NULL,
  "body" TEXT,
  "is_question" BOOLEAN NOT NULL DEFAULT false,
  "asked_for_photo" BOOLEAN NOT NULL DEFAULT false,
  "idempotency_key" UUID,
  "created_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "case_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "case_messages_author" CHECK ("author" IN ('customer', 'support', 'demo-support', 'system')),
  CONSTRAINT "case_messages_body" CHECK ("body" IS NULL OR char_length("body") <= 1000)
);
CREATE UNIQUE INDEX "case_messages_idempotency_key_key" ON "case_messages"("idempotency_key");
CREATE INDEX "case_messages_case_idx" ON "case_messages"("case_id", "created_at");
ALTER TABLE "case_messages" ADD CONSTRAINT "case_messages_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "case_message_staff" (
  "message_id" UUID NOT NULL,
  "staff_id" UUID NOT NULL,
  "staff_name" TEXT NOT NULL,
  "staff_role" TEXT NOT NULL,
  CONSTRAINT "case_message_staff_pkey" PRIMARY KEY ("message_id")
);
ALTER TABLE "case_message_staff" ADD CONSTRAINT "case_message_staff_message_id_fkey"
  FOREIGN KEY ("message_id") REFERENCES "case_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "case_notes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "case_id" UUID NOT NULL,
  "staff_id" UUID NOT NULL,
  "staff_name" TEXT NOT NULL,
  "staff_role" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "case_notes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "case_notes_body" CHECK (char_length("body") BETWEEN 1 AND 500)
);
CREATE INDEX "case_notes_case_idx" ON "case_notes"("case_id", "created_at");
ALTER TABLE "case_notes" ADD CONSTRAINT "case_notes_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "case_photos" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "case_id" UUID NOT NULL,
  "message_id" UUID,
  "upload_id" UUID,
  "owner_kind" TEXT NOT NULL,
  "added_at" TIMESTAMP(3) NOT NULL,
  "deleted_at" TIMESTAMP(3),
  "deleted_reason" TEXT,
  CONSTRAINT "case_photos_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "case_photos_owner" CHECK ("owner_kind" IN ('customer', 'partner')),
  CONSTRAINT "case_photos_deleted" CHECK ("deleted_reason" IS NULL OR "deleted_reason" IN ('retention', 'account-deleted'))
);
CREATE UNIQUE INDEX "case_photos_upload_id_key" ON "case_photos"("upload_id");
CREATE INDEX "case_photos_case_idx" ON "case_photos"("case_id");
ALTER TABLE "case_photos" ADD CONSTRAINT "case_photos_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "case_photos" ADD CONSTRAINT "case_photos_message_id_fkey"
  FOREIGN KEY ("message_id") REFERENCES "case_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "case_photos" ADD CONSTRAINT "case_photos_upload_id_fkey"
  FOREIGN KEY ("upload_id") REFERENCES "uploads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------- kinds

CREATE TABLE "refund_requests" (
  "case_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "request_kind" TEXT NOT NULL,
  "note" TEXT,
  "paid_courier" BOOLEAN,
  "route" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "refund_requests_pkey" PRIMARY KEY ("case_id"),
  CONSTRAINT "refund_requests_kind" CHECK ("request_kind" IN ('food', 'late', 'never-arrived', 'phone')),
  CONSTRAINT "refund_requests_route" CHECK ("route" IN ('card', 'credit', 'sample', 'demo')),
  CONSTRAINT "refund_requests_note" CHECK ("note" IS NULL OR char_length("note") <= 1000)
);
-- U2: one customer request per order; staff phone refunds (A76) may follow a decided one.
CREATE UNIQUE INDEX "refund_requests_one_per_order" ON "refund_requests"("order_id") WHERE "request_kind" <> 'phone';
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "refund_request_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "case_id" UUID NOT NULL,
  "line_no" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "order_item_id" UUID,
  "count" INTEGER NOT NULL DEFAULT 1,
  "problem" TEXT NOT NULL,
  "got_instead" TEXT,
  "figure_cents" INTEGER NOT NULL,
  CONSTRAINT "refund_request_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "refund_request_lines_kind" CHECK ("kind" IN ('dish', 'delivery-fee', 'whole-order')),
  CONSTRAINT "refund_request_lines_problem" CHECK ("problem" IN ('missing', 'wrong', 'damaged', 'cold', 'other', 'late', 'never-arrived')),
  CONSTRAINT "refund_request_lines_dish" CHECK (("kind" = 'dish') = ("order_item_id" IS NOT NULL)),
  CONSTRAINT "refund_request_lines_figures" CHECK ("count" >= 1 AND "figure_cents" >= 0
    AND ("got_instead" IS NULL OR char_length("got_instead") <= 100))
);
CREATE UNIQUE INDEX "refund_request_lines_case_item_key" ON "refund_request_lines"("case_id", "order_item_id");
CREATE UNIQUE INDEX "refund_request_lines_case_no_key" ON "refund_request_lines"("case_id", "line_no");
ALTER TABLE "refund_request_lines" ADD CONSTRAINT "refund_request_lines_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "refund_request_lines" ADD CONSTRAINT "refund_request_lines_order_item_id_fkey"
  FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "order_help_requests" (
  "case_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "reason" TEXT,
  "note" TEXT,
  CONSTRAINT "order_help_requests_pkey" PRIMARY KEY ("case_id"),
  CONSTRAINT "order_help_requests_kind" CHECK ("kind" IN ('cancel', 'late')),
  CONSTRAINT "order_help_requests_reason" CHECK ("reason" IS NULL OR "reason" IN ('mistake', 'too-long', 'change', 'other')),
  CONSTRAINT "order_help_requests_note" CHECK ("note" IS NULL OR char_length("note") <= 300)
);
CREATE UNIQUE INDEX "order_help_requests_order_kind_key" ON "order_help_requests"("order_id", "kind");
ALTER TABLE "order_help_requests" ADD CONSTRAINT "order_help_requests_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "order_help_requests" ADD CONSTRAINT "order_help_requests_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A customer's report about the courier. The decision lives in support_decisions, which the
-- reporter can't read (S6.3: she hears "Reviewed" whatever was decided).
CREATE TABLE "partner_reports" (
  "case_id" UUID NOT NULL,
  "reporter_id" UUID,
  "partner_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "category" "ReportCategory" NOT NULL,
  "description" TEXT,
  "reviewed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL,
  "pool" TEXT NOT NULL DEFAULT 'REAL',
  CONSTRAINT "partner_reports_pkey" PRIMARY KEY ("case_id"),
  CONSTRAINT "partner_reports_description" CHECK ("description" IS NULL OR char_length("description") BETWEEN 10 AND 1000)
);
CREATE UNIQUE INDEX "partner_reports_order_id_key" ON "partner_reports"("order_id");
CREATE INDEX "partner_reports_partner_idx" ON "partner_reports"("partner_id", "created_at");
ALTER TABLE "partner_reports" ADD CONSTRAINT "partner_reports_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "partner_reports" ADD CONSTRAINT "partner_reports_reporter_id_fkey"
  FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "partner_reports" ADD CONSTRAINT "partner_reports_partner_id_fkey"
  FOREIGN KEY ("partner_id") REFERENCES "delivery_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "partner_reports" ADD CONSTRAINT "partner_reports_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A courier's report to Foodz (P65–P67).
CREATE TABLE "partner_incidents" (
  "case_id" UUID NOT NULL,
  "partner_id" UUID NOT NULL,
  "delivery_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "urgent" BOOLEAN NOT NULL DEFAULT false,
  "note" TEXT,
  "details_at" TIMESTAMP(3),
  "pay_entry_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL,
  "pool" TEXT NOT NULL DEFAULT 'REAL',
  CONSTRAINT "partner_incidents_pkey" PRIMARY KEY ("case_id"),
  CONSTRAINT "partner_incidents_kind" CHECK ("kind" IN ('accident', 'unsafe', 'vehicle', 'food-not-ready',
    'food-damaged', 'items-missing', 'customer-rude', 'cash-not-paid', 'address', 'refused', 'address-unsafe', 'other')),
  CONSTRAINT "partner_incidents_stage" CHECK ("stage" IN ('pickup', 'deliver', 'history')),
  CONSTRAINT "partner_incidents_note" CHECK ("note" IS NULL OR char_length("note") <= 500)
);
CREATE UNIQUE INDEX "partner_incidents_delivery_kind_partner_key" ON "partner_incidents"("delivery_id", "kind", "partner_id");
CREATE INDEX "partner_incidents_partner_idx" ON "partner_incidents"("partner_id", "created_at");
ALTER TABLE "partner_incidents" ADD CONSTRAINT "partner_incidents_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "partner_incidents" ADD CONSTRAINT "partner_incidents_partner_id_fkey"
  FOREIGN KEY ("partner_id") REFERENCES "delivery_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "partner_incidents" ADD CONSTRAINT "partner_incidents_delivery_id_fkey"
  FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "partner_incidents" ADD CONSTRAINT "partner_incidents_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- P69: the kind, staff's message and a week; never the order, the date or the customer.
CREATE TABLE "partner_warnings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "case_id" UUID NOT NULL,
  "partner_id" UUID NOT NULL,
  "category" "ReportCategory" NOT NULL,
  "message" TEXT NOT NULL,
  "week_of" DATE NOT NULL,
  "visible_at" TIMESTAMP(3) NOT NULL,
  "notified_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL,
  "pool" TEXT NOT NULL DEFAULT 'REAL',
  CONSTRAINT "partner_warnings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "partner_warnings_message" CHECK (char_length("message") BETWEEN 1 AND 300)
);
CREATE UNIQUE INDEX "partner_warnings_case_id_key" ON "partner_warnings"("case_id");
CREATE INDEX "partner_warnings_partner_idx" ON "partner_warnings"("partner_id", "visible_at");
ALTER TABLE "partner_warnings" ADD CONSTRAINT "partner_warnings_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "partner_warnings" ADD CONSTRAINT "partner_warnings_partner_id_fkey"
  FOREIGN KEY ("partner_id") REFERENCES "delivery_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------- decisions and money

CREATE TABLE "support_decisions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "case_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "total_cents" INTEGER NOT NULL DEFAULT 0,
  "route" TEXT NOT NULL DEFAULT 'none',
  "reason_code" TEXT,
  "message" TEXT,
  "report_action" TEXT,
  "by_kind" TEXT NOT NULL DEFAULT 'staff',
  "decided_at" TIMESTAMP(3) NOT NULL,
  "idempotency_key" UUID NOT NULL,
  "pool" TEXT NOT NULL DEFAULT 'REAL',
  CONSTRAINT "support_decisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_decisions_kind" CHECK ("kind" IN ('refund', 'courier-report', 'incident', 'order-help')),
  CONSTRAINT "support_decisions_outcome" CHECK ("outcome" IN ('approved', 'part-approved', 'rejected',
    'nothing-owed', 'upheld', 'dismissed', 'closed', 'cant-cancel', 'answered')),
  CONSTRAINT "support_decisions_route" CHECK ("route" IN ('card', 'credit', 'credit-instead', 'sample', 'none')),
  CONSTRAINT "support_decisions_action" CHECK ("report_action" IS NULL OR "report_action" IN ('none', 'warned', 'suspended')),
  CONSTRAINT "support_decisions_by" CHECK ("by_kind" IN ('staff', 'demo-bot')),
  CONSTRAINT "support_decisions_figures" CHECK ("total_cents" >= 0 AND ("message" IS NULL OR char_length("message") <= 500))
);
CREATE UNIQUE INDEX "support_decisions_case_id_key" ON "support_decisions"("case_id");
CREATE UNIQUE INDEX "support_decisions_idempotency_key_key" ON "support_decisions"("idempotency_key");
ALTER TABLE "support_decisions" ADD CONSTRAINT "support_decisions_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "support_decision_staff" (
  "decision_id" UUID NOT NULL,
  "staff_id" UUID NOT NULL,
  "staff_name" TEXT NOT NULL,
  "staff_role" TEXT NOT NULL,
  "staff_note" TEXT,
  "step_up" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "support_decision_staff_pkey" PRIMARY KEY ("decision_id"),
  CONSTRAINT "support_decision_staff_note" CHECK ("staff_note" IS NULL OR char_length("staff_note") <= 500)
);
ALTER TABLE "support_decision_staff" ADD CONSTRAINT "support_decision_staff_decision_id_fkey"
  FOREIGN KEY ("decision_id") REFERENCES "support_decisions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "support_decision_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "decision_id" UUID NOT NULL,
  "request_line_id" UUID,
  "kind" TEXT NOT NULL,
  "order_item_id" UUID,
  "choice" TEXT,
  "figure_cents" INTEGER NOT NULL,
  "approved_cents" INTEGER NOT NULL,
  "added_reason" TEXT,
  CONSTRAINT "support_decision_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_decision_lines_kind" CHECK ("kind" IN ('dish', 'delivery-fee', 'tip', 'extra-dish', 'whole-order')),
  CONSTRAINT "support_decision_lines_choice" CHECK ("choice" IS NULL OR "choice" IN ('all', 'half', 'none', 'other')),
  CONSTRAINT "support_decision_lines_reason" CHECK ("added_reason" IS NULL OR "added_reason" IN ('late', 'courier', 'dish-problem', 'goodwill')),
  CONSTRAINT "support_decision_lines_figures" CHECK ("approved_cents" >= 0 AND "approved_cents" <= "figure_cents")
);
CREATE INDEX "support_decision_lines_decision_idx" ON "support_decision_lines"("decision_id");
ALTER TABLE "support_decision_lines" ADD CONSTRAINT "support_decision_lines_decision_id_fkey"
  FOREIGN KEY ("decision_id") REFERENCES "support_decisions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "refund_payments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "case_id" UUID,
  "order_id" UUID NOT NULL,
  "decision_id" UUID,
  "kind" TEXT NOT NULL,
  "attempt" INTEGER NOT NULL DEFAULT 1,
  "amount_cents" INTEGER NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "stripe_refund_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "failure_code" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL,
  "submitted_at" TIMESTAMP(3),
  "settled_at" TIMESTAMP(3),
  "pool" TEXT NOT NULL DEFAULT 'REAL',
  CONSTRAINT "refund_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "refund_payments_kind" CHECK ("kind" IN ('case', 'auto-retry')),
  CONSTRAINT "refund_payments_status" CHECK ("status" IN ('PENDING', 'SUCCEEDED', 'FAILED', 'SAMPLE')),
  CONSTRAINT "refund_payments_figures" CHECK ("amount_cents" > 0 AND "attempt" >= 1),
  CONSTRAINT "refund_payments_case" CHECK (("kind" = 'case') = ("case_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "refund_payments_idempotency_key_key" ON "refund_payments"("idempotency_key");
CREATE UNIQUE INDEX "refund_payments_stripe_refund_id_key" ON "refund_payments"("stripe_refund_id");
-- A77.3: at most one refund under way or done for a case.
CREATE UNIQUE INDEX "refund_payments_one_live" ON "refund_payments"("case_id") WHERE "status" IN ('PENDING', 'SUCCEEDED', 'SAMPLE');
CREATE INDEX "refund_payments_order_idx" ON "refund_payments"("order_id");
CREATE INDEX "refund_payments_pending_idx" ON "refund_payments"("created_at") WHERE "status" = 'PENDING';
ALTER TABLE "refund_payments" ADD CONSTRAINT "refund_payments_case_id_fkey"
  FOREIGN KEY ("case_id") REFERENCES "support_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refund_payments" ADD CONSTRAINT "refund_payments_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refund_payments" ADD CONSTRAINT "refund_payments_decision_id_fkey"
  FOREIGN KEY ("decision_id") REFERENCES "support_decisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------- columns on F3–F8 tables

ALTER TABLE "coupons"
  ADD COLUMN "refund_case_id" UUID,
  ADD COLUMN "source_order_id" UUID,
  ADD COLUMN "parent_coupon_id" UUID,
  ADD COLUMN "leftover_of_order_id" UUID,
  ADD COLUMN "removed_at" TIMESTAMP(3),
  ADD COLUMN "removed_reason" TEXT,
  ADD COLUMN "removed_message" TEXT,
  ADD COLUMN "pool" TEXT NOT NULL DEFAULT 'REAL',
  ADD CONSTRAINT "coupons_removed_reason" CHECK ("removed_reason" IS NULL OR "removed_reason" IN
    ('given-by-mistake', 'replaced-by-card-refund', 'other', 'account-deleted')),
  ADD CONSTRAINT "coupons_removed_message" CHECK ("removed_message" IS NULL OR char_length("removed_message") <= 500);
CREATE UNIQUE INDEX "coupons_refund_case_id_key" ON "coupons"("refund_case_id");
CREATE UNIQUE INDEX "coupons_leftover_of_order_id_key" ON "coupons"("leftover_of_order_id");
CREATE INDEX "coupons_owner_credit_idx" ON "coupons"("owner_user_id") WHERE "is_store_credit";
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_refund_case_id_fkey"
  FOREIGN KEY ("refund_case_id") REFERENCES "support_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_source_order_id_fkey"
  FOREIGN KEY ("source_order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_parent_coupon_id_fkey"
  FOREIGN KEY ("parent_coupon_id") REFERENCES "coupons"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_leftover_of_order_id_fkey"
  FOREIGN KEY ("leftover_of_order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "orders"
  ADD COLUMN "credited_cents" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "orders_credited_cents" CHECK ("credited_cents" >= 0 AND "credited_cents" <= "total_cents");

-- M1.1: the dishes a promo applied to share it. Store credit is every cuisine.
ALTER TABLE "order_items" ADD COLUMN "promo_eligible" BOOLEAN NOT NULL DEFAULT true;
UPDATE "order_items" i
SET promo_eligible = (m.cuisine = ANY (c.cuisines))
FROM "orders" o, "coupons" c, "menu_items" m
WHERE o.id = i.order_id AND c.id = o.coupon_id AND m.id = i.menu_item_id
  AND coalesce(array_length(c.cuisines, 1), 0) > 0;

-- B10: "I can't finish" splits into accident, safety and vehicle; the pick-up sheet and the
-- customer kinds join. Old rows keep 'cant-finish'.
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_problem_kind";
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_problem_kind" CHECK ("problem_kind" IN ('address', 'refused',
  'cant-finish', 'other', 'accident', 'unsafe', 'vehicle', 'customer-rude', 'cash-not-paid', 'food-not-ready',
  'food-damaged', 'items-missing'));

-- ---------------------------------------------------------------- the state machine (Q1.2)

CREATE OR REPLACE FUNCTION app_case_move_allowed(k text, f text, t text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT CASE
      WHEN f = t THEN true
      WHEN f = 'SENT' AND t = 'IN_REVIEW' THEN true
      WHEN f = 'IN_REVIEW' AND t = 'SENT' THEN true
      WHEN f IN ('SENT', 'IN_REVIEW') AND t = 'NEEDS_INFO' THEN k = 'REFUND'
      WHEN f = 'NEEDS_INFO' AND t IN ('IN_REVIEW', 'SENT', 'CLOSED_NO_REPLY') THEN k = 'REFUND'
      WHEN f IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO') AND t = 'ON_HOLD' THEN k = 'REFUND'
      WHEN f = 'ON_HOLD' AND t IN ('SENT', 'CLOSED') THEN k = 'REFUND'
      WHEN f IN ('SENT', 'IN_REVIEW') AND t IN ('APPROVED', 'PART_APPROVED', 'REJECTED') THEN k = 'REFUND'
      WHEN f IN ('SENT', 'IN_REVIEW') AND t IN ('UPHELD', 'DISMISSED') THEN k = 'ABOUT_COURIER'
      WHEN f IN ('SENT', 'IN_REVIEW') AND t = 'CLOSED' THEN k IN ('REFUND', 'ORDER_HELP', 'FROM_COURIER')
      WHEN f IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO') AND t = 'WITHDRAWN' THEN k IN ('REFUND', 'ORDER_HELP')
      ELSE false
    END
  $$;

CREATE OR REPLACE FUNCTION app_case_is_closed(s text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT s IN ('APPROVED', 'PART_APPROVED', 'REJECTED', 'UPHELD', 'DISMISSED', 'CLOSED', 'CLOSED_NO_REPLY', 'WITHDRAWN') $$;

-- Applies to every writer, the owner included: a case moves only along Q1.2 and a decided case
-- never reopens. The version moves on every change.
CREATE OR REPLACE FUNCTION support_cases_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public
  AS $$
BEGIN
  IF NOT app_case_move_allowed(OLD.kind, OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'a % case cannot move from % to %', OLD.kind, OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF app_case_is_closed(OLD.status) AND (NEW.status, NEW.outcome, NEW.decided_at, NEW.closed_at, NEW.kind, NEW.order_id)
      IS DISTINCT FROM (OLD.status, OLD.outcome, OLD.decided_at, OLD.closed_at, OLD.kind, OLD.order_id) THEN
    RAISE EXCEPTION 'a closed case never reopens' USING ERRCODE = 'check_violation';
  END IF;
  NEW.version := OLD.version + 1;
  NEW.updated_at := app_now();
  RETURN NEW;
END
$$;

CREATE TRIGGER support_cases_guard
  BEFORE UPDATE ON "support_cases"
  FOR EACH ROW EXECUTE FUNCTION support_cases_guard();

-- ---------------------------------------------------------------- internal pieces

CREATE OR REPLACE FUNCTION app_case_event(c uuid, t text, kind text, d jsonb DEFAULT '{}') RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  INSERT INTO case_events (id, case_id, type, actor_kind, actor_id, actor_name, data, created_at)
  VALUES (gen_random_uuid(), c, t, kind,
    CASE WHEN kind IN ('system', 'demo-bot') THEN NULL ELSE app_user_id() END,
    CASE WHEN kind = 'staff' THEN (SELECT name FROM users WHERE id = app_user_id()) END,
    coalesce(d, '{}'), app_now());
END
$$;

-- G2: only the sender's own checked uploads of the right purpose, attached nowhere else, within
-- the per-send and per-case limits. Returns the number attached, or -1 when any is refused.
CREATE OR REPLACE FUNCTION app_attach_photos(c uuid, msg uuid, ids uuid[], wanted "UploadPurpose", who text, per_send integer)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  n integer := coalesce(cardinality(ids), 0);
BEGIN
  IF n = 0 THEN
    RETURN 0;
  END IF;
  IF n > per_send OR n <> (SELECT count(DISTINCT x) FROM unnest(ids) x) THEN
    RETURN -1;
  END IF;
  IF (SELECT count(*) FROM uploads u
      WHERE u.id = ANY (ids) AND u.owner_id = app_user_id() AND u.purpose = wanted AND u.status = 'READY'
        AND NOT EXISTS (SELECT 1 FROM case_photos p WHERE p.upload_id = u.id)) <> n THEN
    RETURN -1;
  END IF;
  IF (SELECT count(*) FROM case_photos WHERE case_id = c) + n > 9 THEN
    RETURN -1;
  END IF;
  INSERT INTO case_photos (id, case_id, message_id, upload_id, owner_kind, added_at)
  SELECT gen_random_uuid(), c, msg, x, who, app_now() FROM unnest(ids) x;
  UPDATE support_cases SET photo_count = photo_count + n WHERE id = c;
  RETURN n;
END
$$;

-- M5: one store-credit code for exactly the amount. The code comes from the app's secure random
-- source; a clash on the unique code fails the call and the app retries with a new one.
CREATE OR REPLACE FUNCTION app_issue_store_credit(c uuid, owner uuid, cents integer, credit_code text,
  ends timestamp(3), src uuid, parent uuid, leftover_of uuid, p text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  made uuid;
BEGIN
  IF cents <= 0 OR owner IS NULL OR credit_code !~ '^CREDIT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$' THEN
    RAISE EXCEPTION 'invalid store credit' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO coupons (id, code, description, type, value, min_subtotal_cents, usage_limit, per_user_limit,
    used_count, cuisines, owner_user_id, is_store_credit, is_active, starts_at, ends_at, created_at, updated_at,
    refund_case_id, source_order_id, parent_coupon_id, leftover_of_order_id, pool)
  VALUES (gen_random_uuid(), credit_code, 'Store credit', 'FIXED', cents, 0, 1, 1, 0, '{}', owner, true, true,
    app_now(), ends, app_now(), app_now(), c, src, parent, leftover_of, p)
  RETURNING id INTO made;
  RETURN made;
END
$$;

-- The end of the same store date `months` later: the start of the day after it (U5).
CREATE OR REPLACE FUNCTION app_credit_ends_at(months integer) RETURNS timestamp(3)
  LANGUAGE sql STABLE
  AS $$ SELECT app_store_day_start((app_store_date(app_now()) + make_interval(months => least(greatest(months, 1), 12)))::date + 1) $$;

-- M2: what can still go back. `paid` and `external` (refunds Stripe holds that aren't ours) come
-- from the app's live read; ours and the credit are read here under the order's lock.
CREATE OR REPLACE FUNCTION app_order_refundable(o uuid, paid integer, external integer) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT greatest(0, paid - external
      - coalesce((SELECT sum(amount_cents) FROM refund_payments WHERE order_id = o AND status <> 'FAILED'), 0)
      - (SELECT credited_cents FROM orders WHERE id = o))::integer
    WHERE app_role() IN ('support', 'admin', 'system') OR (SELECT user_id FROM orders WHERE id = o) = app_user_id()
  $$;

-- A71: the holder rules for a staff write. Takes an unassigned case for the caller; refuses one
-- someone else holds unless taken over or idle. Returns 'ok' or 'held'.
CREATE OR REPLACE FUNCTION app_case_hold(c uuid, take_over boolean, idle_minutes integer) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  s support_case_staff%ROWTYPE;
  me uuid := app_user_id();
  my_name text := (SELECT name FROM users WHERE id = me);
BEGIN
  SELECT * INTO s FROM support_case_staff WHERE case_id = c FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO support_case_staff (case_id) VALUES (c);
    SELECT * INTO s FROM support_case_staff WHERE case_id = c FOR UPDATE;
  END IF;
  IF s.holder_id IS NOT NULL AND s.holder_id <> me THEN
    IF NOT take_over AND s.holder_active_at > app_now() - make_interval(mins => idle_minutes) THEN
      RETURN 'held';
    END IF;
    PERFORM app_case_event(c, 'taken-over', 'staff', jsonb_build_object('from', s.holder_id));
  END IF;
  IF s.holder_id IS DISTINCT FROM me THEN
    UPDATE support_case_staff SET holder_id = me, holder_name = my_name, held_since = app_now(),
      holder_active_at = app_now() WHERE case_id = c;
  ELSE
    UPDATE support_case_staff SET holder_active_at = app_now() WHERE case_id = c;
  END IF;
  UPDATE support_cases SET status = CASE WHEN status = 'SENT' THEN 'IN_REVIEW' ELSE status END,
    reviewed_at = coalesce(reviewed_at, app_now())
  WHERE id = c AND (status = 'SENT' OR reviewed_at IS NULL);
  RETURN 'ok';
END
$$;

-- The words of the newest thing that happened to a case, for stale-version answers.
CREATE OR REPLACE FUNCTION app_case_changed(c uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'changed', 'caseId', s.id, 'status', s.status, 'version', s.version,
      'latest', (SELECT jsonb_build_object('type', e.type, 'actorKind', e.actor_kind, 'actorName', e.actor_name,
        'at', e.created_at) FROM case_events e WHERE e.case_id = c ORDER BY e.created_at DESC, e.id DESC LIMIT 1))
    FROM support_cases s WHERE s.id = c
  $$;

CREATE OR REPLACE FUNCTION app_order_event(o uuid, t text, d jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  INSERT INTO order_events (id, order_id, type, actor_id, data, created_at)
  VALUES (gen_random_uuid(), o, t, app_user_id(), d, app_now());
END
$$;

-- ---------------------------------------------------------------- customers file (S2, S6, S7)

-- The common case header. `j` carries the server's figures and clock (contract §1.3, §2.1).
CREATE OR REPLACE FUNCTION app_new_case(k text, o uuid, customer uuid, partner uuid, filed text, key uuid, j jsonb)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  made uuid := gen_random_uuid();
BEGIN
  INSERT INTO support_cases (id, kind, status, order_id, customer_id, partner_id, filed_by, reasons, asked_cents,
    paid_with, urgent, due_minutes, amber_minutes, clock_started_at, due_at, sent_at, pool, idempotency_key, updated_at)
  VALUES (made, k, 'SENT', o, customer, partner, filed,
    coalesce(ARRAY(SELECT jsonb_array_elements_text(j -> 'reasons')), '{}'),
    (j ->> 'askedCents')::integer, j ->> 'paidWith', coalesce((j ->> 'urgent')::boolean, false),
    (j ->> 'dueMinutes')::integer, (j ->> 'amberMinutes')::integer, app_now(), (j ->> 'dueAt')::timestamp(3),
    app_now(), app_caller_pool(), key, app_now());
  INSERT INTO support_case_staff (case_id) VALUES (made);
  PERFORM app_case_event(made, 'sent', CASE WHEN filed = 'staff' THEN 'staff' WHEN filed = 'partner' THEN 'partner' ELSE 'customer' END);
  RETURN made;
END
$$;

-- S2: a refund request. `j`: { kind, note, paidCourier, route, paidWith, askedCents, urgent,
-- dueMinutes, amberMinutes, dueAt, reasons[], lines[{ kind, orderItemId, count, problem,
-- gotInstead, figureCents }] }.
CREATE OR REPLACE FUNCTION app_file_refund_request(target uuid, key uuid, j jsonb, upload_ids uuid[], window_seconds integer)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_user_id();
  o orders%ROWTYPE;
  existing uuid;
  made uuid;
  attached integer;
  window_end timestamp(3);
BEGIN
  IF me IS NULL OR app_role() NOT IN ('customer', 'partner') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT id INTO existing FROM support_cases WHERE idempotency_key = key AND customer_id = me;
  IF existing IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', existing);
  END IF;
  SELECT * INTO o FROM orders WHERE id = target FOR UPDATE;
  IF NOT FOUND OR o.user_id <> me THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF o.status <> 'DELIVERED' OR o.delivered_at IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not-offered', 'why', 'not-delivered');
  END IF;
  window_end := o.delivered_at + make_interval(secs => least(greatest(window_seconds, 1), 86400));
  IF app_now() > window_end THEN
    RETURN jsonb_build_object('outcome', 'window-closed', 'closedAt', window_end);
  END IF;
  IF o.dispute_status IN ('OPEN', 'LOST') THEN
    RETURN jsonb_build_object('outcome', 'disputed');
  END IF;
  SELECT case_id INTO existing FROM refund_requests WHERE order_id = target ORDER BY created_at LIMIT 1;
  IF existing IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'exists', 'caseId', existing);
  END IF;
  IF app_is_demo() AND (j ->> 'note' IS NOT NULL OR coalesce(cardinality(upload_ids), 0) > 0) THEN
    RETURN jsonb_build_object('outcome', 'not-allowed', 'why', 'demo');
  END IF;
  -- Every dish line names one of this order's lines, once, for no more than was ordered.
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(j -> 'lines') AS l(kind text, "orderItemId" uuid, count integer)
    WHERE l.kind = 'dish' AND NOT EXISTS (
      SELECT 1 FROM order_items i WHERE i.id = l."orderItemId" AND i.order_id = target AND l.count BETWEEN 1 AND i.quantity)
  ) OR (SELECT count(*) FROM jsonb_to_recordset(j -> 'lines') AS l("orderItemId" uuid) WHERE l."orderItemId" IS NOT NULL)
      <> (SELECT count(DISTINCT l."orderItemId") FROM jsonb_to_recordset(j -> 'lines') AS l("orderItemId" uuid) WHERE l."orderItemId" IS NOT NULL)
    OR jsonb_array_length(coalesce(j -> 'lines', '[]')) = 0 THEN
    RETURN jsonb_build_object('outcome', 'bad-lines');
  END IF;

  made := app_new_case('REFUND', target, me, NULL, 'customer', key, j);
  INSERT INTO refund_requests (case_id, order_id, request_kind, note, paid_courier, route, created_at)
  VALUES (made, target, j ->> 'kind', j ->> 'note', (j ->> 'paidCourier')::boolean, j ->> 'route', app_now());
  INSERT INTO refund_request_lines (id, case_id, line_no, kind, order_item_id, count, problem, got_instead, figure_cents)
  SELECT gen_random_uuid(), made, e.no, e.v ->> 'kind', (e.v ->> 'orderItemId')::uuid, coalesce((e.v ->> 'count')::integer, 1),
    e.v ->> 'problem', e.v ->> 'gotInstead', (e.v ->> 'figureCents')::integer
  FROM jsonb_array_elements(j -> 'lines') WITH ORDINALITY AS e(v, no);
  attached := app_attach_photos(made, NULL, upload_ids, 'REFUND_PHOTO', 'customer', 3);
  IF attached < 0 THEN
    RAISE EXCEPTION 'bad-uploads' USING ERRCODE = 'P0001', HINT = 'bad-uploads';
  END IF;
  PERFORM app_order_event(target, 'help-requested', jsonb_build_object('caseId', made));
  RETURN jsonb_build_object('outcome', 'filed', 'caseId', made);
END
$$;

-- S7: ask to cancel, or "my order is late", while the order is coming.
CREATE OR REPLACE FUNCTION app_file_order_help(target uuid, key uuid, k text, reason text, note text, j jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_user_id();
  o orders%ROWTYPE;
  existing uuid;
  made uuid;
BEGIN
  IF me IS NULL OR app_role() NOT IN ('customer', 'partner') OR k NOT IN ('cancel', 'late') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT id INTO existing FROM support_cases WHERE idempotency_key = key AND customer_id = me;
  IF existing IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', existing);
  END IF;
  SELECT * INTO o FROM orders WHERE id = target FOR UPDATE;
  IF NOT FOUND OR o.user_id <> me THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF (k = 'cancel' AND o.status NOT IN ('ACCEPTED', 'PREPARING', 'READY'))
    OR (k = 'late' AND (o.status NOT IN ('ACCEPTED', 'PREPARING', 'READY', 'PICKED_UP') OR o.placed_at IS NULL
      OR o.arrival_to_minutes IS NULL OR app_now() <= o.placed_at + make_interval(mins => o.arrival_to_minutes))) THEN
    RETURN jsonb_build_object('outcome', 'not-offered', 'why', CASE WHEN k = 'late' THEN 'not-late' ELSE 'not-preparing' END);
  END IF;
  SELECT case_id INTO existing FROM order_help_requests WHERE order_id = target AND kind = k;
  IF existing IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'exists', 'caseId', existing);
  END IF;
  IF app_is_demo() AND note IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'not-allowed', 'why', 'demo');
  END IF;
  made := app_new_case('ORDER_HELP', target, me, NULL, 'customer', key, j);
  INSERT INTO order_help_requests (case_id, order_id, kind, reason, note) VALUES (made, target, k, reason, note);
  RETURN jsonb_build_object('outcome', 'filed', 'caseId', made);
END
$$;

-- S6: a report about the courier, from pickup to 7 days after delivery, one per order.
CREATE OR REPLACE FUNCTION app_file_courier_report(target uuid, key uuid, cat "ReportCategory", description text,
  upload_ids uuid[], window_days integer, j jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_user_id();
  o orders%ROWTYPE;
  courier uuid;
  courier_user uuid;
  existing uuid;
  made uuid;
BEGIN
  IF me IS NULL OR app_role() NOT IN ('customer', 'partner') THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT id INTO existing FROM support_cases WHERE idempotency_key = key AND customer_id = me;
  IF existing IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', existing);
  END IF;
  SELECT * INTO o FROM orders WHERE id = target FOR UPDATE;
  IF NOT FOUND OR o.user_id <> me THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  SELECT coalesce(d.partner_id, d.ended_partner_id), p.user_id INTO courier, courier_user
  FROM deliveries d LEFT JOIN delivery_partners p ON p.id = coalesce(d.partner_id, d.ended_partner_id)
  WHERE d.order_id = target;
  IF o.status NOT IN ('PICKED_UP', 'DELIVERED') OR o.picked_up_at IS NULL OR courier IS NULL OR courier_user = me THEN
    RETURN jsonb_build_object('outcome', 'not-offered', 'why', 'no-courier');
  END IF;
  IF o.delivered_at IS NOT NULL
    AND app_now() > o.delivered_at + make_interval(days => least(greatest(window_days, 1), 7)) THEN
    RETURN jsonb_build_object('outcome', 'window-closed', 'closedAt', o.delivered_at + make_interval(days => least(greatest(window_days, 1), 7)));
  END IF;
  SELECT case_id INTO existing FROM partner_reports WHERE order_id = target;
  IF existing IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'exists', 'caseId', existing);
  END IF;
  IF app_is_demo() AND coalesce(cardinality(upload_ids), 0) > 0 THEN
    RETURN jsonb_build_object('outcome', 'not-allowed', 'why', 'demo');
  END IF;
  made := app_new_case('ABOUT_COURIER', target, me, courier, 'customer', key, j);
  INSERT INTO partner_reports (case_id, reporter_id, partner_id, order_id, category, description, created_at, pool)
  VALUES (made, me, courier, target, cat, description, app_now(), app_caller_pool());
  IF app_attach_photos(made, NULL, upload_ids, 'REFUND_PHOTO', 'customer', 3) < 0 THEN
    RAISE EXCEPTION 'bad-uploads' USING ERRCODE = 'P0001', HINT = 'bad-uploads';
  END IF;
  RETURN jsonb_build_object('outcome', 'filed', 'caseId', made);
END
$$;

-- S3.4, S3.5: a customer's message; on a question it is the reply and starts a fresh clock.
CREATE OR REPLACE FUNCTION app_add_case_message(c uuid, key uuid, body text, upload_ids uuid[], due timestamp(3))
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_user_id();
  s support_cases%ROWTYPE;
  st support_case_staff%ROWTYPE;
  msg uuid;
  existing uuid;
BEGIN
  SELECT id INTO existing FROM case_messages WHERE idempotency_key = key;
  IF existing IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', c);
  END IF;
  SELECT * INTO s FROM support_cases WHERE id = c;
  IF NOT FOUND OR s.customer_id IS DISTINCT FROM me OR s.kind NOT IN ('REFUND', 'ORDER_HELP') THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  PERFORM 1 FROM orders WHERE id = s.order_id FOR UPDATE;
  SELECT * INTO s FROM support_cases WHERE id = c FOR UPDATE;
  IF s.status NOT IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO') THEN
    RETURN app_case_changed(c);
  END IF;
  IF app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed', 'why', 'demo');
  END IF;
  IF body IS NULL AND coalesce(cardinality(upload_ids), 0) = 0 THEN
    RETURN jsonb_build_object('outcome', 'bad-lines');
  END IF;
  msg := gen_random_uuid();
  INSERT INTO case_messages (id, case_id, author, body, idempotency_key, created_at)
  VALUES (msg, c, 'customer', body, key, app_now());
  IF app_attach_photos(c, msg, upload_ids, 'REFUND_PHOTO', 'customer', 3) < 0 THEN
    RAISE EXCEPTION 'bad-uploads' USING ERRCODE = 'P0001', HINT = 'bad-uploads';
  END IF;
  IF s.status = 'NEEDS_INFO' THEN
    SELECT * INTO st FROM support_case_staff WHERE case_id = c;
    UPDATE support_cases SET status = CASE WHEN st.holder_id IS NULL THEN 'SENT' ELSE 'IN_REVIEW' END,
      paused_reason = NULL, clock_started_at = app_now(), due_minutes = 30, amber_minutes = 10, due_at = due
    WHERE id = c;
    UPDATE support_case_staff SET customer_replied_at = app_now() WHERE case_id = c;
    PERFORM app_case_event(c, 'customer-replied', 'customer');
  ELSE
    UPDATE support_cases SET updated_at = app_now() WHERE id = c;
    PERFORM app_case_event(c, 'customer-message', 'customer');
  END IF;
  RETURN jsonb_build_object('outcome', 'filed', 'caseId', c, 'messageId', msg, 'reply', s.status = 'NEEDS_INFO');
END
$$;

-- S3.6: withdraw before a decision. Order then case, so a decision at the same moment loses or
-- wins cleanly (Q3).
CREATE OR REPLACE FUNCTION app_withdraw_case(c uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_user_id();
  s support_cases%ROWTYPE;
BEGIN
  SELECT * INTO s FROM support_cases WHERE id = c;
  IF NOT FOUND OR s.customer_id IS DISTINCT FROM me OR s.kind NOT IN ('REFUND', 'ORDER_HELP') THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  PERFORM 1 FROM orders WHERE id = s.order_id FOR UPDATE;
  SELECT * INTO s FROM support_cases WHERE id = c FOR UPDATE;
  IF s.status NOT IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO') OR s.version <> expected THEN
    RETURN app_case_changed(c);
  END IF;
  UPDATE support_cases SET status = 'WITHDRAWN', closed_at = app_now(), due_at = NULL, paused_reason = NULL WHERE id = c;
  PERFORM app_case_event(c, 'withdrawn', 'customer');
  RETURN jsonb_build_object('outcome', 'done', 'caseId', c);
END
$$;

-- ---------------------------------------------------------------- couriers report (P65–P67)

-- Opens the incident and its case, or adds the details once to one opened without them.
CREATE OR REPLACE FUNCTION app_open_incident(d deliveries, k text, stage text, details text, upload_ids uuid[], key uuid, j jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  inc partner_incidents%ROWTYPE;
  made uuid;
  me_partner uuid := app_partner_id();
BEGIN
  -- Gate S5: a report is the reporting courier's own; another courier on the same delivery files his.
  SELECT * INTO inc FROM partner_incidents WHERE delivery_id = d.id AND kind = k AND partner_id = me_partner FOR UPDATE;
  IF FOUND THEN
    IF inc.details_at IS NULL AND (details IS NOT NULL OR coalesce(cardinality(upload_ids), 0) > 0)
      AND (SELECT status FROM support_cases WHERE id = inc.case_id) IN ('SENT', 'IN_REVIEW') THEN
      UPDATE partner_incidents SET note = coalesce(inc.note, details), details_at = app_now() WHERE case_id = inc.case_id;
      IF app_attach_photos(inc.case_id, NULL, upload_ids, 'REPORT_PHOTO', 'partner', 3) < 0 THEN
        RAISE EXCEPTION 'bad-uploads' USING ERRCODE = 'P0001', HINT = 'bad-uploads';
      END IF;
      UPDATE support_cases SET updated_at = app_now() WHERE id = inc.case_id;
      RETURN jsonb_build_object('outcome', 'details-added', 'caseId', inc.case_id, 'urgent', inc.urgent);
    END IF;
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', inc.case_id, 'urgent', inc.urgent);
  END IF;
  made := app_new_case('FROM_COURIER', d.order_id, NULL, me_partner, 'partner', key, j);
  INSERT INTO partner_incidents (case_id, partner_id, delivery_id, order_id, kind, stage, urgent, note, details_at, created_at, pool)
  VALUES (made, me_partner, d.id, d.order_id, k, stage, k IN ('accident', 'unsafe'), details,
    CASE WHEN details IS NOT NULL OR coalesce(cardinality(upload_ids), 0) > 0 THEN app_now() END, app_now(), app_caller_pool());
  IF app_attach_photos(made, NULL, upload_ids, 'REPORT_PHOTO', 'partner', 3) < 0 THEN
    RAISE EXCEPTION 'bad-uploads' USING ERRCODE = 'P0001', HINT = 'bad-uploads';
  END IF;
  RETURN jsonb_build_object('outcome', 'filed', 'caseId', made, 'urgent', k IN ('accident', 'unsafe'));
END
$$;

-- F8's problem step (P43, P65), now with the pick-up kinds and the accident, safety and vehicle
-- split. Accident, safety, damaged, missing and unpaid cash also open a case (P65.3).
DROP FUNCTION app_report_problem(uuid, text);
CREATE OR REPLACE FUNCTION app_report_problem(target uuid, kind text, j jsonb DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_partner_id();
  d deliveries%ROWTYPE;
  pickup_kinds constant text[] := ARRAY['food-not-ready', 'food-damaged', 'items-missing', 'accident', 'unsafe', 'other'];
  deliver_kinds constant text[] := ARRAY['no-answer', 'address', 'refused', 'accident', 'unsafe', 'vehicle', 'customer-rude', 'cash-not-paid', 'other'];
  auto_kinds constant text[] := ARRAY['accident', 'unsafe', 'food-damaged', 'items-missing', 'cash-not-paid'];
  stage text;
  incident jsonb := NULL;
BEGIN
  IF me IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not-assigned');
  END IF;
  SELECT * INTO d FROM deliveries WHERE id = target FOR UPDATE;
  IF NOT FOUND OR d.partner_id IS DISTINCT FROM me THEN
    RETURN jsonb_build_object('outcome', 'not-assigned');
  END IF;
  IF d.status = 'PICKED_UP' AND kind = ANY (deliver_kinds) THEN
    stage := 'deliver';
  ELSIF d.status IN ('ASSIGNED', 'AT_RESTAURANT') AND kind = ANY (pickup_kinds) THEN
    stage := 'pickup';
  ELSE
    RETURN jsonb_build_object('outcome', 'not-assigned');
  END IF;
  IF kind = 'cash-not-paid' AND (SELECT payment_method FROM orders WHERE id = d.order_id) <> 'CASH' THEN
    RETURN jsonb_build_object('outcome', 'not-assigned');
  END IF;
  IF kind = 'no-answer' THEN
    IF d.no_answer_since IS NOT NULL THEN
      RETURN jsonb_build_object('outcome', 'replayed', 'since', d.no_answer_since, 'orderId', d.order_id);
    END IF;
    UPDATE deliveries SET no_answer_since = app_now(), version = d.version + 1, updated_at = app_now() WHERE id = d.id;
  ELSE
    UPDATE deliveries SET problem_kind = kind, problem_at = app_now(), version = d.version + 1, updated_at = app_now()
    WHERE id = d.id;
  END IF;
  INSERT INTO order_events (id, order_id, type, actor_id, data, created_at)
  VALUES (gen_random_uuid(), d.order_id, CASE WHEN kind = 'no-answer' THEN 'courier-no-answer' ELSE 'courier-problem' END,
    app_user_id(), jsonb_build_object('partnerId', me, 'reason', kind), app_now());
  IF kind = ANY (auto_kinds) AND j IS NOT NULL THEN
    incident := app_open_incident(d, kind, stage, NULL, NULL, (j ->> 'key')::uuid, j);
  END IF;
  RETURN jsonb_build_object('outcome', 'reported', 'since', app_now(), 'orderId', d.order_id, 'version', d.version + 1,
    'status', d.status, 'incident', incident);
END
$$;

-- P65.3, P66: "Send" on the details step, or a report from the history for 7 days.
CREATE OR REPLACE FUNCTION app_file_incident(target uuid, key uuid, k text, note text, upload_ids uuid[], window_days integer, j jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_partner_id();
  d deliveries%ROWTYPE;
  existing uuid;
  stage text;
  is_cash boolean;
  pickup_kinds constant text[] := ARRAY['food-not-ready', 'food-damaged', 'items-missing', 'accident', 'unsafe', 'other'];
  deliver_kinds constant text[] := ARRAY['address', 'refused', 'accident', 'unsafe', 'vehicle', 'customer-rude', 'cash-not-paid', 'other'];
  history_kinds constant text[] := ARRAY['food-not-ready', 'food-damaged', 'items-missing', 'customer-rude', 'cash-not-paid',
    'address', 'address-unsafe', 'vehicle', 'other'];
BEGIN
  IF me IS NULL OR app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT case_id INTO existing FROM partner_incidents i JOIN support_cases s ON s.id = i.case_id
  WHERE s.idempotency_key = key AND i.partner_id = me;
  IF existing IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', existing);
  END IF;
  SELECT * INTO d FROM deliveries WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  is_cash := (SELECT payment_method = 'CASH' FROM orders WHERE id = d.order_id);
  IF d.partner_id = me AND d.status IN ('ASSIGNED', 'AT_RESTAURANT') THEN
    stage := 'pickup';
  ELSIF d.partner_id = me AND d.status = 'PICKED_UP' THEN
    stage := 'deliver';
  ELSIF d.ended_partner_id = me AND d.status IN ('DELIVERED', 'CANCELLED') AND d.ended_at IS NOT NULL THEN
    IF app_now() > d.ended_at + make_interval(days => least(greatest(window_days, 1), 7)) THEN
      RETURN jsonb_build_object('outcome', 'window-closed', 'closedAt', d.ended_at + make_interval(days => least(greatest(window_days, 1), 7)));
    END IF;
    stage := 'history';
  ELSE
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF NOT (k = ANY (CASE stage WHEN 'pickup' THEN pickup_kinds WHEN 'deliver' THEN deliver_kinds ELSE history_kinds END))
    OR (k = 'cash-not-paid' AND NOT is_cash) THEN
    RETURN jsonb_build_object('outcome', 'not-offered', 'why', 'kind');
  END IF;
  RETURN app_open_incident(d, k, stage, note, upload_ids, key, j);
END
$$;

-- ---------------------------------------------------------------- staff work a case (A71–A75)

CREATE OR REPLACE FUNCTION app_staff_case(c uuid, expected integer, kinds text[], statuses text[], take_over boolean,
  idle_minutes integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  s support_cases%ROWTYPE;
BEGIN
  IF NOT app_is_case_staff() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT * INTO s FROM support_cases WHERE id = c;
  IF NOT FOUND OR s.pool <> 'REAL' OR NOT (s.kind = ANY (kinds)) THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  PERFORM 1 FROM orders WHERE id = s.order_id FOR UPDATE;
  SELECT * INTO s FROM support_cases WHERE id = c FOR UPDATE;
  IF s.version <> expected OR NOT (s.status = ANY (statuses)) THEN
    RETURN app_case_changed(c);
  END IF;
  IF s.customer_id = app_user_id() THEN
    RETURN jsonb_build_object('outcome', 'own-case');
  END IF;
  IF idle_minutes IS NOT NULL AND app_case_hold(c, take_over, idle_minutes) = 'held' THEN
    RETURN (SELECT jsonb_build_object('outcome', 'held', 'holderName', holder_name, 'since', held_since,
      'activeAt', holder_active_at) FROM support_case_staff WHERE case_id = c);
  END IF;
  RETURN jsonb_build_object('outcome', 'ok', 'caseId', c, 'orderId', s.order_id);
END
$$;

CREATE OR REPLACE FUNCTION app_take_case(c uuid, expected integer, take_over boolean, idle_minutes integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  previous uuid := (SELECT holder_id FROM support_case_staff WHERE case_id = c);
BEGIN
  r := app_staff_case(c, expected, ARRAY['REFUND', 'ORDER_HELP', 'ABOUT_COURIER', 'FROM_COURIER'],
    ARRAY['SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD'], take_over, idle_minutes);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  IF previous IS NULL OR previous <> app_user_id() THEN
    PERFORM app_case_event(c, 'taken', 'staff');
  END IF;
  RETURN r || jsonb_build_object('previousHolder', CASE WHEN previous <> app_user_id() THEN previous END);
END
$$;

CREATE OR REPLACE FUNCTION app_release_case(c uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
BEGIN
  r := app_staff_case(c, expected, ARRAY['REFUND', 'ORDER_HELP', 'ABOUT_COURIER', 'FROM_COURIER'],
    ARRAY['SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD'], false, NULL);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  UPDATE support_case_staff SET holder_id = NULL, holder_name = NULL, held_since = NULL, holder_active_at = NULL WHERE case_id = c;
  UPDATE support_cases SET status = CASE WHEN status = 'IN_REVIEW' THEN 'SENT' ELSE status END WHERE id = c;
  PERFORM app_case_event(c, 'released', 'staff');
  RETURN r;
END
$$;

CREATE OR REPLACE FUNCTION app_assign_case(c uuid, expected integer, assignee uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  who users%ROWTYPE;
BEGIN
  IF app_role() <> 'admin' OR app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  r := app_staff_case(c, expected, ARRAY['REFUND', 'ORDER_HELP', 'ABOUT_COURIER', 'FROM_COURIER'],
    ARRAY['SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD'], false, NULL);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  SELECT * INTO who FROM users WHERE id = assignee;
  IF NOT FOUND OR who.role NOT IN ('support', 'admin') OR who.is_demo OR NOT coalesce(who.two_factor_enabled, false)
    OR coalesce(who.banned, false) OR who.deleted_at IS NOT NULL
    OR ((SELECT needs_admin FROM support_case_staff WHERE case_id = c) AND who.role <> 'admin') THEN
    RETURN jsonb_build_object('outcome', 'bad-assignee');
  END IF;
  UPDATE support_case_staff SET holder_id = who.id, holder_name = who.name, held_since = app_now(), holder_active_at = app_now()
  WHERE case_id = c;
  UPDATE support_cases SET status = CASE WHEN status = 'SENT' THEN 'IN_REVIEW' ELSE status END,
    reviewed_at = coalesce(reviewed_at, app_now()) WHERE id = c;
  PERFORM app_case_event(c, 'assigned', 'staff', jsonb_build_object('to', who.id));
  RETURN r || jsonb_build_object('assigneeId', who.id);
END
$$;

-- A73.6, A80.3: "Ask an admin": unassigned, on the admins' list.
CREATE OR REPLACE FUNCTION app_mark_needs_admin(c uuid, expected integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
BEGIN
  r := app_staff_case(c, expected, ARRAY['REFUND', 'FROM_COURIER'], ARRAY['SENT', 'IN_REVIEW'], false, NULL);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  UPDATE support_case_staff SET needs_admin = true, needs_admin_at = app_now(), holder_id = NULL, holder_name = NULL,
    held_since = NULL, holder_active_at = NULL WHERE case_id = c;
  UPDATE support_cases SET status = 'SENT' WHERE id = c;
  PERFORM app_case_event(c, 'needs-admin', 'staff');
  RETURN r;
END
$$;

-- A74.1: a question for the customer; the clock stops.
CREATE OR REPLACE FUNCTION app_ask_customer(c uuid, expected integer, question text, ask_photo boolean, take_over boolean,
  idle_minutes integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  msg uuid := gen_random_uuid();
BEGIN
  r := app_staff_case(c, expected, ARRAY['REFUND'], ARRAY['SENT', 'IN_REVIEW'], take_over, idle_minutes);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  INSERT INTO case_messages (id, case_id, author, body, is_question, asked_for_photo, created_at)
  VALUES (msg, c, 'support', question, true, ask_photo, app_now());
  INSERT INTO case_message_staff (message_id, staff_id, staff_name, staff_role)
  VALUES (msg, app_user_id(), (SELECT name FROM users WHERE id = app_user_id()), app_role());
  UPDATE support_cases SET status = 'NEEDS_INFO', due_at = NULL, paused_reason = 'needs-info' WHERE id = c;
  PERFORM app_case_event(c, 'info-requested', 'staff');
  RETURN r || jsonb_build_object('askedAt', app_now());
END
$$;

-- A74.3: a message without deciding.
CREATE OR REPLACE FUNCTION app_reply_case(c uuid, expected integer, body text, take_over boolean, idle_minutes integer)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  msg uuid := gen_random_uuid();
BEGIN
  r := app_staff_case(c, expected, ARRAY['REFUND', 'ORDER_HELP'], ARRAY['SENT', 'IN_REVIEW', 'NEEDS_INFO'], take_over, idle_minutes);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  INSERT INTO case_messages (id, case_id, author, body, created_at) VALUES (msg, c, 'support', body, app_now());
  INSERT INTO case_message_staff (message_id, staff_id, staff_name, staff_role)
  VALUES (msg, app_user_id(), (SELECT name FROM users WHERE id = app_user_id()), app_role());
  UPDATE support_cases SET updated_at = app_now() WHERE id = c;
  PERFORM app_case_event(c, 'staff-reply', 'staff');
  RETURN r;
END
$$;

-- A72.5: a note only staff see; no holder or version needed.
CREATE OR REPLACE FUNCTION app_add_case_note(c uuid, body text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  made uuid := gen_random_uuid();
BEGIN
  IF NOT app_is_case_staff() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM support_cases WHERE id = c AND pool = 'REAL') THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  INSERT INTO case_notes (id, case_id, staff_id, staff_name, staff_role, body, created_at)
  VALUES (made, c, app_user_id(), (SELECT name FROM users WHERE id = app_user_id()), app_role(), body, app_now());
  RETURN jsonb_build_object('outcome', 'done', 'noteId', made);
END
$$;

-- ---------------------------------------------------------------- refund decisions (A73, A76, A77)

-- The decision itself, for a case already locked and checked. `d`: { outcome, status, total,
-- route, reasonCode, message, staffNote, stepUp, paidCents, externalCents, refundKey, credit
-- { code, endsAt } | null, lines[{ requestLineId, kind, orderItemId, choice, figureCents,
-- approvedCents, addedReason }] }.
CREATE OR REPLACE FUNCTION app_apply_refund_decision(c uuid, key uuid, d jsonb, by_kind text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  s support_cases%ROWTYPE;
  o orders%ROWTYPE;
  total integer := (d ->> 'total')::integer;
  route text := d ->> 'route';
  dec uuid := gen_random_uuid();
  coupon uuid := NULL;
  payment uuid := NULL;
  refundable integer;
BEGIN
  SELECT * INTO s FROM support_cases WHERE id = c;
  SELECT * INTO o FROM orders WHERE id = s.order_id;
  IF total > 0 THEN
    IF o.dispute_status IN ('OPEN', 'LOST') THEN
      RETURN jsonb_build_object('outcome', 'disputed');
    END IF;
    refundable := app_order_refundable(o.id, (d ->> 'paidCents')::integer, (d ->> 'externalCents')::integer);
    IF total > refundable THEN
      RETURN jsonb_build_object('outcome', 'money-changed', 'refundableNowCents', refundable);
    END IF;
  END IF;
  INSERT INTO support_decisions (id, case_id, kind, outcome, total_cents, route, reason_code, message, by_kind, decided_at,
    idempotency_key, pool)
  VALUES (dec, c, 'refund', d ->> 'outcome', total, CASE WHEN total = 0 THEN 'none' ELSE route END, d ->> 'reasonCode',
    d ->> 'message', by_kind, app_now(), key, s.pool);
  IF by_kind = 'staff' THEN
    INSERT INTO support_decision_staff (decision_id, staff_id, staff_name, staff_role, staff_note, step_up)
    VALUES (dec, app_user_id(), (SELECT name FROM users WHERE id = app_user_id()), app_role(), d ->> 'staffNote',
      coalesce((d ->> 'stepUp')::boolean, false));
  END IF;
  INSERT INTO support_decision_lines (id, decision_id, request_line_id, kind, order_item_id, choice, figure_cents,
    approved_cents, added_reason)
  SELECT gen_random_uuid(), dec, l."requestLineId", l.kind, l."orderItemId", l.choice, l."figureCents", l."approvedCents", l."addedReason"
  FROM jsonb_to_recordset(coalesce(d -> 'lines', '[]')) AS l("requestLineId" uuid, kind text, "orderItemId" uuid, choice text,
    "figureCents" integer, "approvedCents" integer, "addedReason" text);

  IF total > 0 AND route IN ('credit', 'credit-instead') THEN
    coupon := app_issue_store_credit(c, s.customer_id, total, d -> 'credit' ->> 'code',
      (d -> 'credit' ->> 'endsAt')::timestamp(3), o.id, NULL, NULL, s.pool);
    UPDATE orders SET credited_cents = credited_cents + total WHERE id = o.id;
    PERFORM app_order_event(o.id, 'credit-issued', jsonb_build_object('cents', total, 'caseId', c));
  ELSIF total > 0 AND route IN ('card', 'sample') THEN
    payment := gen_random_uuid();
    INSERT INTO refund_payments (id, case_id, order_id, decision_id, kind, attempt, amount_cents, idempotency_key, status,
      created_at, settled_at, pool)
    VALUES (payment, c, o.id, dec, 'case', 1, total, d ->> 'refundKey', CASE WHEN route = 'sample' THEN 'SAMPLE' ELSE 'PENDING' END,
      app_now(), CASE WHEN route = 'sample' THEN app_now() END, s.pool);
  END IF;
  UPDATE support_cases SET status = d ->> 'status', outcome = CASE WHEN d ->> 'status' = 'CLOSED' THEN 'nothing-owed' END,
    decided_at = app_now(), closed_at = app_now(), due_at = NULL, paused_reason = NULL,
    money_state = CASE WHEN total = 0 THEN NULL WHEN route IN ('credit', 'credit-instead') THEN 'credited'
      WHEN route = 'sample' THEN 'sample' ELSE 'pending' END
  WHERE id = c;
  IF d ->> 'outcome' = 'rejected' THEN
    PERFORM app_order_event(o.id, 'refund-rejected', jsonb_build_object('caseId', c));
  ELSIF total > 0 THEN
    PERFORM app_order_event(o.id, 'refund-approved', jsonb_build_object('cents', total, 'to', route, 'caseId', c));
  END IF;
  PERFORM app_case_event(c, 'decided', by_kind, jsonb_build_object('outcome', d ->> 'outcome', 'cents', total, 'route', route));
  RETURN jsonb_build_object('outcome', 'decided', 'caseId', c, 'decisionId', dec, 'couponId', coupon,
    'refundPaymentId', payment, 'version', (SELECT version FROM support_cases WHERE id = c));
END
$$;

CREATE OR REPLACE FUNCTION app_decide_refund(c uuid, key uuid, expected integer, d jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  done uuid;
BEGIN
  IF NOT app_is_case_staff() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT case_id INTO done FROM support_decisions WHERE idempotency_key = key;
  IF done IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', done);
  END IF;
  -- U9: SUPPORT approves up to $100.00 a case, here as in the service.
  IF app_role() = 'support' AND (d ->> 'total')::integer > 10000 THEN
    RETURN jsonb_build_object('outcome', 'over-cap');
  END IF;
  r := app_staff_case(c, expected, ARRAY['REFUND'], ARRAY['SENT', 'IN_REVIEW'], coalesce((d ->> 'takeOver')::boolean, false),
    coalesce((d ->> 'idleMinutes')::integer, 60));
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  RETURN app_apply_refund_decision(c, key, d, 'staff');
END
$$;

-- A76: a refund staff make from the order page, recorded as a case already decided.
CREATE OR REPLACE FUNCTION app_create_staff_refund(target uuid, key uuid, j jsonb, d jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  o orders%ROWTYPE;
  done uuid;
  made uuid;
  open_case uuid;
BEGIN
  IF NOT app_is_case_staff() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT case_id INTO done FROM support_decisions WHERE idempotency_key = key;
  IF done IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', done);
  END IF;
  IF app_role() = 'support' AND (d ->> 'total')::integer > 10000 THEN
    RETURN jsonb_build_object('outcome', 'over-cap');
  END IF;
  SELECT * INTO o FROM orders WHERE id = target FOR UPDATE;
  IF NOT FOUND OR coalesce((SELECT is_demo FROM users WHERE id = o.user_id), false) THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF o.status <> 'DELIVERED' THEN
    RETURN jsonb_build_object('outcome', 'not-offered', 'why', 'not-delivered');
  END IF;
  SELECT s.id INTO open_case FROM support_cases s
  WHERE s.order_id = target AND s.kind = 'REFUND' AND s.status IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD');
  IF open_case IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'exists', 'caseId', open_case);
  END IF;
  -- Checked before anything is written, so a refusal leaves no case behind.
  IF o.dispute_status IN ('OPEN', 'LOST') THEN
    RETURN jsonb_build_object('outcome', 'disputed');
  END IF;
  IF (d ->> 'total')::integer > app_order_refundable(target, (d ->> 'paidCents')::integer, (d ->> 'externalCents')::integer) THEN
    RETURN jsonb_build_object('outcome', 'money-changed', 'refundableNowCents',
      app_order_refundable(target, (d ->> 'paidCents')::integer, (d ->> 'externalCents')::integer));
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(j -> 'lines') AS l(kind text, "orderItemId" uuid, count integer)
    WHERE l.kind = 'dish' AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.id = l."orderItemId" AND i.order_id = target
      AND l.count BETWEEN 1 AND i.quantity)) THEN
    RETURN jsonb_build_object('outcome', 'bad-lines');
  END IF;
  made := gen_random_uuid();
  INSERT INTO support_cases (id, kind, status, order_id, customer_id, filed_by, reasons, asked_cents, paid_with,
    due_minutes, amber_minutes, clock_started_at, sent_at, reviewed_at, pool, idempotency_key, updated_at)
  VALUES (made, 'REFUND', 'IN_REVIEW', target, o.user_id, 'staff',
    coalesce(ARRAY(SELECT jsonb_array_elements_text(j -> 'reasons')), '{}'), (j ->> 'askedCents')::integer,
    j ->> 'paidWith', 30, 10, app_now(), app_now(), app_now(), 'REAL', key, app_now());
  INSERT INTO support_case_staff (case_id, holder_id, holder_name, held_since, holder_active_at, filed_by_staff_id, filed_by_staff_name)
  SELECT made, u.id, u.name, app_now(), app_now(), u.id, u.name FROM users u WHERE u.id = app_user_id();
  INSERT INTO refund_requests (case_id, order_id, request_kind, route, created_at)
  VALUES (made, target, 'phone', j ->> 'route', app_now());
  INSERT INTO refund_request_lines (id, case_id, line_no, kind, order_item_id, count, problem, figure_cents)
  SELECT gen_random_uuid(), made, e.no, e.v ->> 'kind', (e.v ->> 'orderItemId')::uuid, coalesce((e.v ->> 'count')::integer, 1),
    e.v ->> 'problem', (e.v ->> 'figureCents')::integer
  FROM jsonb_array_elements(j -> 'lines') WITH ORDINALITY AS e(v, no);
  PERFORM app_case_event(made, 'sent', 'staff', jsonb_build_object('phone', true));
  -- The decision's lines name the request lines just written, matched by order line.
  RETURN app_apply_refund_decision(made, key, d || jsonb_build_object('lines', (
    SELECT coalesce(jsonb_agg(x || jsonb_build_object('requestLineId', rl.id)), '[]')
    FROM jsonb_array_elements(coalesce(d -> 'lines', '[]')) x
    LEFT JOIN refund_request_lines rl ON rl.case_id = made AND rl.order_item_id = (x ->> 'orderItemId')::uuid
      AND x ->> 'kind' = 'dish')), 'staff');
END
$$;

-- A77.1: "Try again" with a new key; the failed attempt stays (A77.3).
CREATE OR REPLACE FUNCTION app_retry_case_refund(c uuid, expected integer, paid integer, external integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  last refund_payments%ROWTYPE;
  payment uuid := gen_random_uuid();
BEGIN
  r := app_staff_case(c, expected, ARRAY['REFUND'], ARRAY['APPROVED', 'PART_APPROVED'], true, NULL);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  SELECT * INTO last FROM refund_payments WHERE case_id = c ORDER BY attempt DESC LIMIT 1;
  IF NOT FOUND OR last.status <> 'FAILED' OR EXISTS (SELECT 1 FROM refund_payments WHERE case_id = c AND status <> 'FAILED') THEN
    RETURN app_case_changed(c);
  END IF;
  -- Gate S1: once credit was given instead, the card refund is never sent as well.
  IF (SELECT money_state FROM support_cases WHERE id = c) = 'credit-instead'
    OR EXISTS (SELECT 1 FROM coupons WHERE refund_case_id = c) THEN
    RETURN jsonb_build_object('outcome', 'credit-given');
  END IF;
  IF (SELECT dispute_status FROM orders WHERE id = last.order_id) IN ('OPEN', 'LOST') THEN
    RETURN jsonb_build_object('outcome', 'disputed');
  END IF;
  IF last.amount_cents > app_order_refundable(last.order_id, paid, external) THEN
    RETURN jsonb_build_object('outcome', 'money-changed', 'refundableNowCents', app_order_refundable(last.order_id, paid, external));
  END IF;
  INSERT INTO refund_payments (id, case_id, order_id, decision_id, kind, attempt, amount_cents, idempotency_key, status, created_at, pool)
  VALUES (payment, c, last.order_id, last.decision_id, 'case', last.attempt + 1, last.amount_cents,
    format('refund-%s-case-%s-retry-%s', last.order_id, c, last.attempt), 'PENDING', app_now(), last.pool);
  UPDATE support_cases SET money_state = 'pending' WHERE id = c;
  PERFORM app_case_event(c, 'refund-retried', 'staff', jsonb_build_object('attempt', last.attempt + 1, 'cents', last.amount_cents));
  RETURN r || jsonb_build_object('refundPaymentId', payment, 'cents', last.amount_cents);
END
$$;

-- A77.1: "Give credit instead" for the amount the card couldn't take. `paid` and `external` come
-- from the app's live read, as for a decision: the failed amount may have gone back another way since.
CREATE OR REPLACE FUNCTION app_credit_instead(c uuid, expected integer, credit_code text, ends timestamp(3),
  paid integer, external integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  last refund_payments%ROWTYPE;
  s support_cases%ROWTYPE;
  coupon uuid;
BEGIN
  r := app_staff_case(c, expected, ARRAY['REFUND'], ARRAY['APPROVED', 'PART_APPROVED'], true, NULL);
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  SELECT * INTO s FROM support_cases WHERE id = c;
  SELECT * INTO last FROM refund_payments WHERE case_id = c ORDER BY attempt DESC LIMIT 1;
  IF NOT FOUND OR last.status <> 'FAILED' OR EXISTS (SELECT 1 FROM refund_payments WHERE case_id = c AND status <> 'FAILED')
    OR EXISTS (SELECT 1 FROM coupons WHERE refund_case_id = c) THEN
    RETURN app_case_changed(c);
  END IF;
  IF (SELECT dispute_status FROM orders WHERE id = s.order_id) IN ('OPEN', 'LOST') THEN
    RETURN jsonb_build_object('outcome', 'disputed');
  END IF;
  IF last.amount_cents > app_order_refundable(s.order_id, paid, external) THEN
    RETURN jsonb_build_object('outcome', 'money-changed', 'refundableNowCents', app_order_refundable(s.order_id, paid, external));
  END IF;
  coupon := app_issue_store_credit(c, s.customer_id, last.amount_cents, credit_code, ends, s.order_id, NULL, NULL, s.pool);
  UPDATE orders SET credited_cents = credited_cents + last.amount_cents WHERE id = s.order_id;
  UPDATE support_cases SET money_state = 'credit-instead' WHERE id = c;
  PERFORM app_order_event(s.order_id, 'credit-issued', jsonb_build_object('cents', last.amount_cents, 'caseId', c));
  PERFORM app_case_event(c, 'credit-instead', 'staff', jsonb_build_object('cents', last.amount_cents));
  RETURN r || jsonb_build_object('couponId', coupon, 'cents', last.amount_cents);
END
$$;

-- A77.2: retry an automatic refund (F4, F5) that gave up, with a new key.
CREATE OR REPLACE FUNCTION app_retry_auto_refund(target uuid, expected integer, amount integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  o orders%ROWTYPE;
  n integer;
  payment uuid := gen_random_uuid();
BEGIN
  IF NOT app_is_case_staff() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT * INTO o FROM orders WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF o.version <> expected THEN
    RETURN jsonb_build_object('outcome', 'changed', 'version', o.version);
  END IF;
  IF o.auto_refund_reason IS NULL OR o.payment_method <> 'CARD' OR o.payment_status = 'REFUNDED' OR amount <= 0
    OR EXISTS (SELECT 1 FROM refund_payments WHERE order_id = target AND kind = 'auto-retry' AND status = 'PENDING') THEN
    RETURN jsonb_build_object('outcome', 'not-offered');
  END IF;
  n := (SELECT count(*) FROM refund_payments WHERE order_id = target AND kind = 'auto-retry') + 1;
  INSERT INTO refund_payments (id, order_id, kind, attempt, amount_cents, idempotency_key, status, created_at)
  VALUES (payment, target, 'auto-retry', n, amount, format('refund-%s-%s-retry-%s', target, o.auto_refund_reason, n), 'PENDING', app_now());
  RETURN jsonb_build_object('outcome', 'done', 'refundPaymentId', payment, 'attempt', n);
END
$$;

-- ---------------------------------------------------------------- store credit (M6, M7)

CREATE OR REPLACE FUNCTION app_remove_store_credit(target uuid, reason text, message text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  c coupons%ROWTYPE;
BEGIN
  IF app_role() <> 'admin' OR app_is_demo() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT * INTO c FROM coupons WHERE id = target AND is_store_credit AND pool = 'REAL';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF c.source_order_id IS NOT NULL THEN
    PERFORM 1 FROM orders WHERE id = c.source_order_id FOR UPDATE;
  END IF;
  SELECT * INTO c FROM coupons WHERE id = target FOR UPDATE;
  IF c.removed_at IS NOT NULL OR NOT c.is_active THEN
    RETURN jsonb_build_object('outcome', 'not-removable', 'state', 'removed');
  END IF;
  IF EXISTS (SELECT 1 FROM coupon_redemptions WHERE coupon_id = target AND status = 'RESERVED') THEN
    RETURN jsonb_build_object('outcome', 'not-removable', 'state', 'held');
  END IF;
  IF c.used_count > 0 OR EXISTS (SELECT 1 FROM coupon_redemptions WHERE coupon_id = target AND status = 'REDEEMED') THEN
    RETURN jsonb_build_object('outcome', 'not-removable', 'state', 'used');
  END IF;
  IF c.ends_at IS NOT NULL AND c.ends_at <= app_now() THEN
    RETURN jsonb_build_object('outcome', 'not-removable', 'state', 'expired');
  END IF;
  UPDATE coupons SET is_active = false, removed_at = app_now(), removed_reason = reason, removed_message = message,
    updated_at = app_now() WHERE id = target;
  IF c.source_order_id IS NOT NULL THEN
    UPDATE orders SET credited_cents = greatest(0, credited_cents - c.value) WHERE id = c.source_order_id;
  END IF;
  IF c.refund_case_id IS NOT NULL THEN
    PERFORM app_case_event(c.refund_case_id, 'credit-removed', 'staff', jsonb_build_object('cents', c.value));
  END IF;
  RETURN jsonb_build_object('outcome', 'done', 'ownerId', c.owner_user_id, 'cents', c.value);
END
$$;

-- M6.3: the credit left over when the order it paid for is delivered, once per order.
CREATE OR REPLACE FUNCTION app_issue_credit_leftover(target uuid, credit_code text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  o orders%ROWTYPE;
  r coupon_redemptions%ROWTYPE;
  parent coupons%ROWTYPE;
  made uuid;
BEGIN
  IF app_role() <> 'system' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT * INTO o FROM orders WHERE id = target FOR UPDATE;
  IF NOT FOUND OR o.status <> 'DELIVERED' THEN
    RETURN jsonb_build_object('outcome', 'none');
  END IF;
  SELECT * INTO r FROM coupon_redemptions WHERE order_id = target AND status = 'REDEEMED';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'none');
  END IF;
  SELECT * INTO parent FROM coupons WHERE id = r.coupon_id AND is_store_credit;
  IF NOT FOUND OR parent.value <= r.discount_cents THEN
    RETURN jsonb_build_object('outcome', 'none');
  END IF;
  IF EXISTS (SELECT 1 FROM coupons WHERE leftover_of_order_id = target) THEN
    RETURN jsonb_build_object('outcome', 'replayed');
  END IF;
  made := app_issue_store_credit(NULL, parent.owner_user_id, parent.value - r.discount_cents, credit_code, parent.ends_at,
    parent.source_order_id, parent.id, target, parent.pool);
  RETURN jsonb_build_object('outcome', 'issued', 'couponId', made, 'cents', parent.value - r.discount_cents);
END
$$;

-- M6.4: a credit released after its end gets a week from the release.
CREATE OR REPLACE FUNCTION coupon_redemptions_extend_credit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF NEW.status = 'RELEASED' AND OLD.status IS DISTINCT FROM 'RELEASED' THEN
    UPDATE coupons SET ends_at = app_store_day_start(app_store_date(app_now()) + 8), updated_at = app_now()
    WHERE id = NEW.coupon_id AND is_store_credit AND ends_at IS NOT NULL AND ends_at <= app_now();
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER coupon_redemptions_extend_credit
  AFTER UPDATE OF status ON "coupon_redemptions"
  FOR EACH ROW EXECUTE FUNCTION coupon_redemptions_extend_credit();

-- A78.3: store credit is written by the functions above (running as the owner) and the seed. The
-- app role may only count its use, as checkout does for every code.
CREATE OR REPLACE FUNCTION coupons_guard_store_credit() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public
  AS $$
DECLARE
  owner_writes boolean := pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'MEMBER');
BEGIN
  IF owner_writes THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.is_store_credit THEN
    RAISE EXCEPTION 'permission denied: store credit is issued by support decisions only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' AND OLD.is_store_credit THEN
    RAISE EXCEPTION 'permission denied: store credit is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.is_store_credit OR NEW.is_store_credit)
    AND (to_jsonb(NEW) - 'used_count' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'used_count' - 'updated_at') THEN
    RAISE EXCEPTION 'permission denied: store credit changes only its use count' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

CREATE TRIGGER coupons_guard_store_credit
  BEFORE INSERT OR UPDATE OR DELETE ON "coupons"
  FOR EACH ROW EXECUTE FUNCTION coupons_guard_store_credit();

-- ---------------------------------------------------------------- reports about couriers (A79)

-- `d`: { decision: dismiss | uphold, reasonCode, action: warn | suspend | none, warning,
-- delaySeconds, staffNote, stepUp, takeOver, idleMinutes }.
CREATE OR REPLACE FUNCTION app_decide_courier_report(c uuid, key uuid, expected integer, d jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  done uuid;
  rep partner_reports%ROWTYPE;
  dec uuid := gen_random_uuid();
  upheld boolean := d ->> 'decision' = 'uphold';
  act text := CASE WHEN d ->> 'decision' = 'uphold' THEN coalesce(d ->> 'action', 'none') END;
  ended timestamp(3);
  warning uuid := NULL;
BEGIN
  IF NOT app_is_case_staff() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT case_id INTO done FROM support_decisions WHERE idempotency_key = key;
  IF done IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', done);
  END IF;
  r := app_staff_case(c, expected, ARRAY['ABOUT_COURIER'], ARRAY['SENT', 'IN_REVIEW'], coalesce((d ->> 'takeOver')::boolean, false),
    coalesce((d ->> 'idleMinutes')::integer, 60));
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  SELECT * INTO rep FROM partner_reports WHERE case_id = c;
  INSERT INTO support_decisions (id, case_id, kind, outcome, reason_code, report_action, decided_at, idempotency_key, pool)
  VALUES (dec, c, 'courier-report', CASE WHEN upheld THEN 'upheld' ELSE 'dismissed' END, d ->> 'reasonCode',
    CASE WHEN act = 'warn' THEN 'warned' WHEN act = 'suspend' THEN 'suspended' WHEN upheld THEN 'none' END, app_now(), key, 'REAL');
  INSERT INTO support_decision_staff (decision_id, staff_id, staff_name, staff_role, staff_note, step_up)
  VALUES (dec, app_user_id(), (SELECT name FROM users WHERE id = app_user_id()), app_role(), d ->> 'staffNote',
    coalesce((d ->> 'stepUp')::boolean, false));
  IF act = 'warn' THEN
    SELECT coalesce(ended_at, delivered_at, app_now()) INTO ended FROM deliveries WHERE order_id = rep.order_id;
    ended := coalesce(ended, app_now());
    warning := gen_random_uuid();
    INSERT INTO partner_warnings (id, case_id, partner_id, category, message, week_of, visible_at, created_at, pool)
    VALUES (warning, c, rep.partner_id, rep.category, d ->> 'warning',
      app_store_date(ended) - (extract(isodow FROM app_store_date(ended))::integer - 1),
      greatest(app_now(), ended + make_interval(secs => least(greatest(coalesce((d ->> 'delaySeconds')::integer, 86400), 0), 86400))),
      app_now(), 'REAL');
  END IF;
  UPDATE partner_reports SET reviewed_at = app_now() WHERE case_id = c;
  UPDATE support_cases SET status = CASE WHEN upheld THEN 'UPHELD' ELSE 'DISMISSED' END, decided_at = app_now(),
    closed_at = app_now(), due_at = NULL WHERE id = c;
  PERFORM app_case_event(c, 'decided', 'staff', jsonb_build_object('outcome', CASE WHEN upheld THEN 'upheld' ELSE 'dismissed' END, 'action', act));
  RETURN r || jsonb_build_object('outcome', 'decided', 'decisionId', dec, 'warningId', warning, 'partnerId', rep.partner_id,
    'reporterId', rep.reporter_id, 'orderId', rep.order_id);
END
$$;

-- A80: close a courier's report with a message; F9's pay entry, when added, is linked.
CREATE OR REPLACE FUNCTION app_close_incident(c uuid, key uuid, expected integer, d jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  done uuid;
  dec uuid := gen_random_uuid();
BEGIN
  IF NOT app_is_case_staff() THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT case_id INTO done FROM support_decisions WHERE idempotency_key = key;
  IF done IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', done);
  END IF;
  r := app_staff_case(c, expected, ARRAY['FROM_COURIER'], ARRAY['SENT', 'IN_REVIEW'], coalesce((d ->> 'takeOver')::boolean, false),
    coalesce((d ->> 'idleMinutes')::integer, 60));
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  INSERT INTO support_decisions (id, case_id, kind, outcome, reason_code, message, decided_at, idempotency_key, pool)
  VALUES (dec, c, 'incident', 'closed', d ->> 'reasonCode', d ->> 'message', app_now(), key, 'REAL');
  INSERT INTO support_decision_staff (decision_id, staff_id, staff_name, staff_role, staff_note, step_up)
  VALUES (dec, app_user_id(), (SELECT name FROM users WHERE id = app_user_id()), app_role(), d ->> 'staffNote',
    coalesce((d ->> 'stepUp')::boolean, false));
  UPDATE partner_incidents SET pay_entry_id = (d ->> 'payEntryId')::uuid WHERE case_id = c AND d ->> 'payEntryId' IS NOT NULL;
  UPDATE support_cases SET status = 'CLOSED', outcome = 'closed', decided_at = app_now(), closed_at = app_now(), due_at = NULL
  WHERE id = c;
  PERFORM app_case_event(c, 'decided', 'staff', jsonb_build_object('outcome', 'closed', 'pay', d ->> 'payEntryId' IS NOT NULL));
  RETURN r || jsonb_build_object('outcome', 'decided', 'decisionId', dec);
END
$$;

-- A75: "Can't cancel", or a reply that closes an order-help case.
CREATE OR REPLACE FUNCTION app_answer_order_help(c uuid, expected integer, d jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  r jsonb;
  dec uuid := gen_random_uuid();
  msg uuid := gen_random_uuid();
  answer text := d ->> 'answer';
BEGIN
  r := app_staff_case(c, expected, ARRAY['ORDER_HELP'], ARRAY['SENT', 'IN_REVIEW'], coalesce((d ->> 'takeOver')::boolean, false),
    coalesce((d ->> 'idleMinutes')::integer, 60));
  IF r ->> 'outcome' <> 'ok' THEN
    RETURN r;
  END IF;
  IF answer NOT IN ('cant-cancel', 'reply-and-close')
    OR (answer = 'cant-cancel' AND (SELECT kind FROM order_help_requests WHERE case_id = c) <> 'cancel') THEN
    RETURN jsonb_build_object('outcome', 'bad-lines');
  END IF;
  INSERT INTO support_decisions (id, case_id, kind, outcome, reason_code, message, decided_at, idempotency_key, pool)
  VALUES (dec, c, 'order-help', CASE WHEN answer = 'cant-cancel' THEN 'cant-cancel' ELSE 'answered' END, d ->> 'reasonCode',
    d ->> 'message', app_now(), gen_random_uuid(), 'REAL');
  INSERT INTO support_decision_staff (decision_id, staff_id, staff_name, staff_role)
  VALUES (dec, app_user_id(), (SELECT name FROM users WHERE id = app_user_id()), app_role());
  INSERT INTO case_messages (id, case_id, author, body, created_at) VALUES (msg, c, 'support', d ->> 'message', app_now());
  INSERT INTO case_message_staff (message_id, staff_id, staff_name, staff_role)
  VALUES (msg, app_user_id(), (SELECT name FROM users WHERE id = app_user_id()), app_role());
  UPDATE support_cases SET status = 'CLOSED', outcome = CASE WHEN answer = 'cant-cancel' THEN 'cant-cancel' ELSE 'answered' END,
    decided_at = app_now(), closed_at = app_now(), due_at = NULL WHERE id = c;
  PERFORM app_case_event(c, 'decided', 'staff', jsonb_build_object('outcome', answer));
  RETURN r || jsonb_build_object('outcome', 'decided');
END
$$;

-- ---------------------------------------------------------------- the platform (jobs, webhooks)

-- M3, M4: what Stripe said about one of our refunds. FAILED never goes back.
CREATE OR REPLACE FUNCTION app_settle_refund_payment(target uuid, stripe_id text, stripe_status text, failure text)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  p refund_payments%ROWTYPE;
  next_status text;
BEGIN
  IF app_role() <> 'system' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT * INTO p FROM refund_payments WHERE id = target;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  PERFORM 1 FROM orders WHERE id = p.order_id FOR UPDATE;
  SELECT * INTO p FROM refund_payments WHERE id = target FOR UPDATE;
  next_status := CASE
    WHEN stripe_status = 'succeeded' THEN 'SUCCEEDED'
    WHEN stripe_status IN ('failed', 'canceled') THEN 'FAILED'
    ELSE 'PENDING' END;
  IF p.status IN ('FAILED', 'SAMPLE') OR (p.status = 'SUCCEEDED' AND next_status <> 'FAILED')
    OR (p.status = next_status AND p.stripe_refund_id IS NOT DISTINCT FROM coalesce(stripe_id, p.stripe_refund_id)) THEN
    RETURN jsonb_build_object('outcome', 'unchanged', 'status', p.status, 'caseId', p.case_id, 'orderId', p.order_id);
  END IF;
  UPDATE refund_payments SET status = next_status, stripe_refund_id = coalesce(stripe_id, stripe_refund_id),
    failure_code = CASE WHEN next_status = 'FAILED' THEN left(coalesce(failure, 'failed'), 60) END,
    submitted_at = coalesce(submitted_at, app_now()), settled_at = CASE WHEN next_status = 'PENDING' THEN NULL ELSE app_now() END
  WHERE id = target;
  IF p.case_id IS NOT NULL AND next_status <> p.status THEN
    UPDATE support_cases SET money_state = CASE next_status WHEN 'SUCCEEDED' THEN 'refunded' WHEN 'FAILED' THEN 'failed' ELSE 'pending' END
    WHERE id = p.case_id AND money_state IS DISTINCT FROM 'credit-instead';
    PERFORM app_case_event(p.case_id, CASE next_status WHEN 'SUCCEEDED' THEN 'refund-succeeded' WHEN 'FAILED' THEN 'refund-failed' ELSE 'refund-retried' END,
      'system', jsonb_build_object('cents', p.amount_cents, 'attempt', p.attempt));
    IF next_status = 'FAILED' THEN
      PERFORM app_order_event(p.order_id, 'refund-failed', jsonb_build_object('cents', p.amount_cents, 'caseId', p.case_id));
    END IF;
  END IF;
  RETURN jsonb_build_object('outcome', 'settled', 'previous', p.status, 'status', next_status, 'caseId', p.case_id,
    'orderId', p.order_id, 'cents', p.amount_cents, 'kind', p.kind);
END
$$;

-- S3.4: one reminder 24 hours after the question, if it is still the open question.
CREATE OR REPLACE FUNCTION app_support_remind(c uuid, asked timestamp(3)) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF app_role() <> 'system' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  PERFORM 1 FROM support_cases WHERE id = c FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM support_cases WHERE id = c AND status = 'NEEDS_INFO')
    OR (SELECT max(created_at) FROM case_messages WHERE case_id = c AND is_question) IS DISTINCT FROM asked
    OR EXISTS (SELECT 1 FROM case_events WHERE case_id = c AND type = 'reminder-sent' AND created_at >= asked) THEN
    RETURN jsonb_build_object('outcome', 'none');
  END IF;
  PERFORM app_case_event(c, 'reminder-sent', 'system');
  RETURN jsonb_build_object('outcome', 'remind', 'caseId', c);
END
$$;

-- A74.4: closed 48 hours after the question without a reply.
CREATE OR REPLACE FUNCTION app_support_close_no_reply(c uuid, asked timestamp(3)) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF app_role() <> 'system' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  PERFORM 1 FROM support_cases WHERE id = c FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM support_cases WHERE id = c AND status = 'NEEDS_INFO')
    OR (SELECT max(created_at) FROM case_messages WHERE case_id = c AND is_question) IS DISTINCT FROM asked THEN
    RETURN jsonb_build_object('outcome', 'none');
  END IF;
  UPDATE support_cases SET status = 'CLOSED_NO_REPLY', closed_at = app_now(), paused_reason = NULL WHERE id = c;
  PERFORM app_case_event(c, 'closed-no-reply', 'system');
  RETURN jsonb_build_object('outcome', 'closed', 'caseId', c);
END
$$;

-- P69.1: claims a warning once it is visible, for its one notice and email.
CREATE OR REPLACE FUNCTION app_release_warning(target uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  w partner_warnings%ROWTYPE;
BEGIN
  IF app_role() <> 'system' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  UPDATE partner_warnings SET notified_at = app_now()
  WHERE id = target AND notified_at IS NULL AND visible_at <= app_now()
  RETURNING * INTO w;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'none');
  END IF;
  RETURN jsonb_build_object('outcome', 'release', 'partnerId', w.partner_id,
    'userId', (SELECT user_id FROM delivery_partners WHERE id = w.partner_id), 'category', w.category);
END
$$;

-- G4: photos of cases closed more than `days` ago. Returns the keys to delete from storage.
CREATE OR REPLACE FUNCTION app_support_photo_retention(days integer) RETURNS TABLE (upload_id uuid, key text, bucket text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF app_role() <> 'system' THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH due AS (
    SELECT s.id FROM support_cases s
    WHERE s.closed_at IS NOT NULL AND s.closed_at <= app_now() - make_interval(days => greatest(days, 0))
      AND EXISTS (SELECT 1 FROM case_photos p WHERE p.case_id = s.id AND p.deleted_at IS NULL)
    LIMIT 200
  ), marked AS (
    UPDATE case_photos p SET deleted_at = app_now(), deleted_reason = 'retention'
    WHERE p.case_id IN (SELECT id FROM due) AND p.deleted_at IS NULL
    RETURNING p.upload_id, p.case_id
  ), cases AS (
    UPDATE support_cases s SET photos_deleted_at = app_now() WHERE s.id IN (SELECT DISTINCT case_id FROM marked) RETURNING s.id
  ), gone AS (
    UPDATE uploads u SET status = 'DELETED' WHERE u.id IN (SELECT m.upload_id FROM marked m) RETURNING u.id, u.key, u.bucket::text
  )
  SELECT g.id, g.key, g.bucket FROM gone g;
END
$$;

-- F2: deleting an account (U21, Q9.2). Returns the uploads to delete from storage after commit.
CREATE OR REPLACE FUNCTION app_erase_own_support_data() RETURNS TABLE (upload_id uuid, key text, bucket text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  me uuid := app_user_id();
  partner uuid := app_partner_id();
BEGIN
  IF me IS NULL OR app_is_demo() THEN
    RETURN;
  END IF;
  UPDATE support_cases SET status = 'WITHDRAWN', outcome = 'account-deleted', closed_at = app_now(), due_at = NULL,
    paused_reason = NULL
  WHERE customer_id = me AND kind IN ('REFUND', 'ORDER_HELP') AND status IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO');
  UPDATE support_cases SET status = 'CLOSED', closed_at = app_now(), due_at = NULL, paused_reason = NULL
  WHERE customer_id = me AND kind = 'REFUND' AND status = 'ON_HOLD';
  DELETE FROM case_messages m USING support_cases s WHERE s.id = m.case_id AND s.customer_id = me AND m.author = 'customer';
  UPDATE refund_requests r SET note = NULL FROM support_cases s WHERE s.id = r.case_id AND s.customer_id = me;
  UPDATE refund_request_lines l SET got_instead = NULL FROM support_cases s WHERE s.id = l.case_id AND s.customer_id = me;
  UPDATE order_help_requests h SET note = NULL FROM support_cases s WHERE s.id = h.case_id AND s.customer_id = me;
  UPDATE partner_reports SET description = NULL, reporter_id = NULL WHERE reporter_id = me;
  UPDATE coupons SET is_active = false, removed_at = app_now(), removed_reason = 'account-deleted', updated_at = app_now()
  WHERE owner_user_id = me AND is_store_credit AND removed_at IS NULL AND is_active AND used_count = 0
    AND NOT EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = coupons.id AND r.status IN ('RESERVED', 'REDEEMED'));
  UPDATE case_photos p SET deleted_at = app_now(), deleted_reason = 'account-deleted'
  FROM uploads u WHERE u.id = p.upload_id AND u.owner_id = me AND p.deleted_at IS NULL;
  UPDATE support_cases SET customer_id = NULL WHERE customer_id = me;
  RETURN QUERY
    SELECT u.id, u.key, u.bucket::text FROM uploads u
    WHERE u.owner_id = me AND u.purpose IN ('REFUND_PHOTO', 'REPORT_PHOTO');
END
$$;

-- U20: "Foodz demo support" answers a demo case: a refund in full as practice credit, a report
-- reviewed, an order-help case answered. Demo cases only.
CREATE OR REPLACE FUNCTION app_demo_bot_answer(c uuid, credit_code text, ends timestamp(3), d jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  s support_cases%ROWTYPE;
BEGIN
  IF app_role() <> 'system' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  SELECT * INTO s FROM support_cases WHERE id = c;
  IF NOT FOUND OR s.pool <> 'DEMO' THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  PERFORM 1 FROM orders WHERE id = s.order_id FOR UPDATE;
  SELECT * INTO s FROM support_cases WHERE id = c FOR UPDATE;
  IF s.status NOT IN ('SENT', 'IN_REVIEW') THEN
    RETURN jsonb_build_object('outcome', 'none');
  END IF;
  IF s.kind = 'REFUND' THEN
    RETURN app_apply_refund_decision(c, gen_random_uuid(), d || jsonb_build_object('credit',
      jsonb_build_object('code', credit_code, 'endsAt', ends)), 'demo-bot');
  ELSIF s.kind = 'ABOUT_COURIER' THEN
    INSERT INTO support_decisions (id, case_id, kind, outcome, report_action, by_kind, decided_at, idempotency_key, pool)
    VALUES (gen_random_uuid(), c, 'courier-report', 'dismissed', NULL, 'demo-bot', app_now(), gen_random_uuid(), 'DEMO');
    UPDATE partner_reports SET reviewed_at = app_now() WHERE case_id = c;
    UPDATE support_cases SET status = 'DISMISSED', decided_at = app_now(), closed_at = app_now(), due_at = NULL WHERE id = c;
  ELSIF s.kind = 'ORDER_HELP' THEN
    INSERT INTO support_decisions (id, case_id, kind, outcome, message, by_kind, decided_at, idempotency_key, pool)
    VALUES (gen_random_uuid(), c, 'order-help', 'answered', d ->> 'message', 'demo-bot', app_now(), gen_random_uuid(), 'DEMO');
    INSERT INTO case_messages (id, case_id, author, body, created_at) VALUES (gen_random_uuid(), c, 'demo-support', d ->> 'message', app_now());
    UPDATE support_cases SET status = 'CLOSED', outcome = 'answered', decided_at = app_now(), closed_at = app_now(), due_at = NULL WHERE id = c;
  ELSE
    RETURN jsonb_build_object('outcome', 'none');
  END IF;
  PERFORM app_case_event(c, 'decided', 'demo-bot');
  RETURN jsonb_build_object('outcome', 'decided', 'caseId', c);
END
$$;

-- The nightly demo reset's F10 part: every demo case and demo credit goes.
CREATE OR REPLACE FUNCTION app_reset_demo_f10() RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  cases integer;
  credits integer;
BEGIN
  IF app_role() <> 'system' THEN
    RETURN jsonb_build_object('outcome', 'not-allowed');
  END IF;
  DELETE FROM refund_payments WHERE pool = 'DEMO';
  UPDATE coupons SET refund_case_id = NULL WHERE pool = 'DEMO' AND refund_case_id IS NOT NULL;
  DELETE FROM support_cases WHERE pool = 'DEMO';
  GET DIAGNOSTICS cases = ROW_COUNT;
  DELETE FROM coupons c WHERE c.pool = 'DEMO' AND c.is_store_credit
    AND NOT EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = c.id);
  GET DIAGNOSTICS credits = ROW_COUNT;
  RETURN jsonb_build_object('outcome', 'done', 'cases', cases, 'credits', credits);
END
$$;

-- U11: the three flags staff see on a customer.
CREATE OR REPLACE FUNCTION app_customer_support_flags(ids uuid[]) RETURNS TABLE (user_id uuid, requests_30d integer,
  never_arrived_90d integer, paid_90d_cents bigint, back_90d_cents bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT u.id,
      (SELECT count(*) FROM support_cases s WHERE s.customer_id = u.id AND s.kind = 'REFUND' AND s.filed_by = 'customer'
        AND s.sent_at >= app_now() - interval '30 days')::integer,
      (SELECT count(*) FROM refund_requests r JOIN support_cases s ON s.id = r.case_id WHERE s.customer_id = u.id
        AND r.request_kind = 'never-arrived' AND s.sent_at >= app_now() - interval '90 days')::integer,
      (SELECT coalesce(sum(o.total_cents), 0) FROM orders o WHERE o.user_id = u.id AND o.status = 'DELIVERED'
        AND o.delivered_at >= app_now() - interval '90 days')::bigint,
      (SELECT coalesce(sum(o.refunded_cents + o.credited_cents), 0) FROM orders o WHERE o.user_id = u.id
        AND o.delivered_at >= app_now() - interval '90 days')::bigint
    FROM unnest(ids) AS u(id)
    WHERE app_is_case_staff() OR app_role() = 'system'
  $$;

-- U16: upheld reports decided in the last 30 days.
CREATE OR REPLACE FUNCTION app_courier_flags(ids uuid[]) RETURNS TABLE (partner_id uuid, upheld_30d integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT p.id, (SELECT count(*) FROM support_cases s
      WHERE s.partner_id = p.id AND s.kind = 'ABOUT_COURIER' AND s.status = 'UPHELD' AND s.pool = 'REAL'
        AND s.decided_at >= app_now() - interval '30 days')::integer
    FROM unnest(ids) AS p(id)
    WHERE app_is_case_staff() OR app_role() = 'system'
  $$;

-- ---------------------------------------------------------------- the order moves on (A75.3, M8)

CREATE OR REPLACE FUNCTION orders_support_moved() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT s.id, h.kind FROM support_cases s JOIN order_help_requests h ON h.case_id = s.id
    WHERE s.order_id = NEW.id AND s.status IN ('SENT', 'IN_REVIEW')
      AND ((h.kind = 'cancel' AND NEW.status IN ('PICKED_UP', 'DELIVERED', 'CANCELLED'))
        OR (h.kind = 'late' AND NEW.status IN ('DELIVERED', 'CANCELLED')))
    FOR UPDATE OF s
  LOOP
    UPDATE support_cases SET status = 'CLOSED',
      outcome = CASE WHEN c.kind = 'cancel' AND NEW.status = 'CANCELLED' THEN 'cancelled' ELSE 'order-moved' END,
      closed_at = app_now(), due_at = NULL
    WHERE id = c.id;
    PERFORM app_case_event(c.id, 'closed-order-moved', CASE WHEN app_role() IN ('support', 'admin') THEN 'staff' ELSE 'system' END,
      jsonb_build_object('status', NEW.status));
  END LOOP;
  RETURN NEW;
END
$$;

CREATE TRIGGER orders_support_moved
  AFTER UPDATE OF status ON "orders"
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION orders_support_moved();

-- M8.2: a dispute holds open requests; won, they come back with a fresh clock (the app
-- recomputes it in open time after the commit); lost, they close.
CREATE OR REPLACE FUNCTION orders_support_dispute() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  c uuid;
BEGIN
  IF NEW.dispute_status = 'OPEN' THEN
    FOR c IN SELECT id FROM support_cases WHERE order_id = NEW.id AND kind = 'REFUND'
      AND status IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO') FOR UPDATE
    LOOP
      UPDATE support_cases SET status = 'ON_HOLD', due_at = NULL, paused_reason = 'on-hold' WHERE id = c;
      PERFORM app_case_event(c, 'on-hold', 'system');
    END LOOP;
  ELSIF NEW.dispute_status = 'WON' THEN
    FOR c IN SELECT id FROM support_cases WHERE order_id = NEW.id AND kind = 'REFUND' AND status = 'ON_HOLD' FOR UPDATE
    LOOP
      UPDATE support_cases SET status = 'SENT', paused_reason = NULL, clock_started_at = app_now(), due_minutes = 30,
        amber_minutes = 10, due_at = app_now() + interval '30 minutes' WHERE id = c;
      PERFORM app_case_event(c, 'resumed', 'system');
    END LOOP;
  ELSIF NEW.dispute_status = 'LOST' THEN
    FOR c IN SELECT id FROM support_cases WHERE order_id = NEW.id AND kind = 'REFUND' AND status = 'ON_HOLD' FOR UPDATE
    LOOP
      UPDATE support_cases SET status = 'CLOSED', outcome = 'dispute-lost', closed_at = app_now(), paused_reason = NULL
      WHERE id = c;
      PERFORM app_case_event(c, 'closed-dispute-lost', 'system');
    END LOOP;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER orders_support_dispute
  AFTER UPDATE OF dispute_status ON "orders"
  FOR EACH ROW WHEN (OLD.dispute_status IS DISTINCT FROM NEW.dispute_status)
  EXECUTE FUNCTION orders_support_dispute();

-- The app recomputes a restarted clock in open time (contract §1.3).
CREATE OR REPLACE FUNCTION app_support_set_due(c uuid, due timestamp(3), started timestamp(3)) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF app_role() <> 'system' THEN
    RETURN;
  END IF;
  UPDATE support_cases SET due_at = due WHERE id = c AND status IN ('SENT', 'IN_REVIEW') AND clock_started_at = started;
END
$$;

-- ---------------------------------------------------------------- views for staff

-- The queue (A70): real staff read real cases; the demo admin reads demo cases in full and real
-- ones masked: kind, status, due and order number only (A83.1).
CREATE VIEW support_case_directory WITH (security_barrier = true) AS
SELECT
  s.id, s.number, s.kind, s.status, s.outcome, s.order_id, o.number AS order_number, o.payment_method,
  s.customer_id, s.partner_id, s.filed_by, s.reasons, s.paid_with, s.photo_count, s.urgent, s.due_minutes,
  s.amber_minutes, s.clock_started_at, s.due_at, s.paused_reason, s.money_state, s.sent_at, s.decided_at,
  s.closed_at, s.version, s.pool,
  (s.pool = 'REAL' AND (SELECT app_is_demo())) AS masked,
  CASE WHEN s.pool = 'REAL' AND (SELECT app_is_demo()) THEN NULL ELSE s.asked_cents END AS asked_cents,
  CASE WHEN s.pool = 'REAL' AND (SELECT app_is_demo()) THEN mask_name(cu.name) ELSE cu.name END AS customer_name,
  CASE WHEN s.pool = 'REAL' AND (SELECT app_is_demo()) THEN NULL ELSE cu.email END AS customer_email,
  coalesce(s.partner_id, d.ended_partner_id, d.partner_id) AS courier_id,
  CASE WHEN s.pool = 'REAL' AND (SELECT app_is_demo()) THEN mask_name(pu.name) ELSE pu.name END AS courier_name,
  CASE WHEN s.pool = 'REAL' AND (SELECT app_is_demo()) THEN NULL ELSE pu.email END AS courier_email,
  st.holder_id,
  CASE WHEN s.pool = 'REAL' AND (SELECT app_is_demo()) THEN mask_name(st.holder_name) ELSE st.holder_name END AS holder_name,
  st.held_since, st.holder_active_at, st.needs_admin, st.customer_replied_at,
  CASE WHEN s.pool = 'REAL' AND (SELECT app_is_demo()) THEN NULL
    ELSE (SELECT rp.amount_cents FROM refund_payments rp WHERE rp.case_id = s.id ORDER BY rp.attempt DESC LIMIT 1) END AS refund_cents
FROM support_cases s
JOIN orders o ON o.id = s.order_id
LEFT JOIN deliveries d ON d.order_id = s.order_id
LEFT JOIN users cu ON cu.id = coalesce(s.customer_id, CASE WHEN s.kind = 'FROM_COURIER' THEN o.user_id END)
LEFT JOIN delivery_partners p ON p.id = coalesce(s.partner_id, d.ended_partner_id, d.partner_id)
LEFT JOIN users pu ON pu.id = p.user_id
LEFT JOIN support_case_staff st ON st.case_id = s.id
WHERE (SELECT app_role()) = 'system'
  OR ((SELECT app_role()) IN ('support', 'admin') AND NOT (SELECT app_is_demo()) AND s.pool = 'REAL')
  OR ((SELECT app_role()) = 'admin' AND (SELECT app_is_demo()));

-- Photo keys for real support staff only (G3.1); the uploads policy stays owner and platform.
CREATE VIEW support_photo_directory WITH (security_barrier = true) AS
SELECT p.id, p.case_id, p.message_id, p.owner_kind, p.added_at, p.deleted_at, u.key, u.status AS upload_status, u.id AS upload_id
FROM case_photos p
JOIN support_cases s ON s.id = p.case_id
LEFT JOIN uploads u ON u.id = p.upload_id
WHERE (SELECT app_role()) = 'system'
  OR ((SELECT app_role()) IN ('support', 'admin') AND NOT (SELECT app_is_demo()) AND s.pool = 'REAL');

-- ---------------------------------------------------------------- row-level security (Q4)

ALTER TABLE "support_cases" ENABLE ROW LEVEL SECURITY;
CREATE POLICY support_cases_read ON "support_cases" FOR SELECT
  USING (
    (SELECT app_role()) = 'system'
    OR (kind IN ('REFUND', 'ORDER_HELP') AND customer_id = (SELECT app_user_id()))
    OR (kind = 'FROM_COURIER' AND partner_id = (SELECT app_partner_id()))
    OR ((SELECT app_role()) IN ('support', 'admin') AND NOT (SELECT app_is_demo()) AND pool = 'REAL')
    OR ((SELECT app_role()) = 'admin' AND (SELECT app_is_demo()) AND pool = 'DEMO')
  );

-- Staff-only side tables.
ALTER TABLE "support_case_staff" ENABLE ROW LEVEL SECURITY;
CREATE POLICY support_case_staff_read ON "support_case_staff" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'support', 'admin') AND case_id IN (SELECT id FROM support_cases));
ALTER TABLE "case_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY case_events_read ON "case_events" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'support', 'admin') AND case_id IN (SELECT id FROM support_cases));
ALTER TABLE "case_notes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY case_notes_read ON "case_notes" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'support', 'admin') AND case_id IN (SELECT id FROM support_cases));
ALTER TABLE "case_message_staff" ENABLE ROW LEVEL SECURITY;
CREATE POLICY case_message_staff_read ON "case_message_staff" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'support', 'admin')
    AND message_id IN (SELECT id FROM case_messages));
ALTER TABLE "support_decision_staff" ENABLE ROW LEVEL SECURITY;
CREATE POLICY support_decision_staff_read ON "support_decision_staff" FOR SELECT
  USING ((SELECT app_role()) IN ('system', 'support', 'admin')
    AND decision_id IN (SELECT id FROM support_decisions));

-- Tables that follow the case header's visibility.
ALTER TABLE "case_messages" ENABLE ROW LEVEL SECURITY;
CREATE POLICY case_messages_read ON "case_messages" FOR SELECT USING (case_id IN (SELECT id FROM support_cases));
ALTER TABLE "case_photos" ENABLE ROW LEVEL SECURITY;
CREATE POLICY case_photos_read ON "case_photos" FOR SELECT USING (case_id IN (SELECT id FROM support_cases));
ALTER TABLE "refund_requests" ENABLE ROW LEVEL SECURITY;
CREATE POLICY refund_requests_read ON "refund_requests" FOR SELECT USING (case_id IN (SELECT id FROM support_cases));
ALTER TABLE "refund_request_lines" ENABLE ROW LEVEL SECURITY;
CREATE POLICY refund_request_lines_read ON "refund_request_lines" FOR SELECT USING (case_id IN (SELECT id FROM support_cases));
ALTER TABLE "order_help_requests" ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_help_requests_read ON "order_help_requests" FOR SELECT USING (case_id IN (SELECT id FROM support_cases));
ALTER TABLE "support_decisions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY support_decisions_read ON "support_decisions" FOR SELECT USING (case_id IN (SELECT id FROM support_cases));
ALTER TABLE "support_decision_lines" ENABLE ROW LEVEL SECURITY;
CREATE POLICY support_decision_lines_read ON "support_decision_lines" FOR SELECT
  USING (decision_id IN (SELECT id FROM support_decisions));

-- The reporter reads her own report (never its decision); the courier reported never does.
ALTER TABLE "partner_reports" ENABLE ROW LEVEL SECURITY;
CREATE POLICY partner_reports_read ON "partner_reports" FOR SELECT
  USING (
    (SELECT app_role()) = 'system'
    OR (reporter_id IS NOT NULL AND reporter_id = (SELECT app_user_id()))
    OR ((SELECT app_role()) IN ('support', 'admin') AND NOT (SELECT app_is_demo()) AND pool = 'REAL')
    OR ((SELECT app_role()) = 'admin' AND (SELECT app_is_demo()) AND pool = 'DEMO')
  );
ALTER TABLE "partner_incidents" ENABLE ROW LEVEL SECURITY;
CREATE POLICY partner_incidents_read ON "partner_incidents" FOR SELECT
  USING (
    (SELECT app_role()) = 'system'
    OR partner_id = (SELECT app_partner_id())
    OR ((SELECT app_role()) IN ('support', 'admin') AND NOT (SELECT app_is_demo()) AND pool = 'REAL')
    OR ((SELECT app_role()) = 'admin' AND (SELECT app_is_demo()) AND pool = 'DEMO')
  );
ALTER TABLE "partner_warnings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY partner_warnings_read ON "partner_warnings" FOR SELECT
  USING (
    (SELECT app_role()) = 'system'
    OR (partner_id = (SELECT app_partner_id()) AND visible_at <= (SELECT app_now()))
    OR ((SELECT app_role()) IN ('support', 'admin') AND NOT (SELECT app_is_demo()) AND pool = 'REAL')
    OR ((SELECT app_role()) = 'admin' AND (SELECT app_is_demo()) AND pool = 'DEMO')
  );
ALTER TABLE "refund_payments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY refund_payments_read ON "refund_payments" FOR SELECT
  USING (
    (SELECT app_role()) = 'system'
    OR (case_id IS NOT NULL AND case_id IN (SELECT id FROM support_cases))
    OR (case_id IS NULL AND (SELECT app_role()) IN ('support', 'admin') AND NOT (SELECT app_is_demo()))
  );

-- ---------------------------------------------------------------- grants (three roles)

REVOKE ALL ON FUNCTION app_is_case_staff(), app_staff_sees_pool(text), app_caller_pool(),
  app_case_move_allowed(text, text, text), app_case_is_closed(text), app_case_event(uuid, text, text, jsonb),
  app_attach_photos(uuid, uuid, uuid[], "UploadPurpose", text, integer),
  app_issue_store_credit(uuid, uuid, integer, text, timestamp(3), uuid, uuid, uuid, text), app_credit_ends_at(integer),
  app_order_refundable(uuid, integer, integer), app_case_hold(uuid, boolean, integer), app_case_changed(uuid),
  app_order_event(uuid, text, jsonb), app_new_case(text, uuid, uuid, uuid, text, uuid, jsonb),
  app_file_refund_request(uuid, uuid, jsonb, uuid[], integer), app_file_order_help(uuid, uuid, text, text, text, jsonb),
  app_file_courier_report(uuid, uuid, "ReportCategory", text, uuid[], integer, jsonb),
  app_add_case_message(uuid, uuid, text, uuid[], timestamp(3)), app_withdraw_case(uuid, integer),
  app_open_incident(deliveries, text, text, text, uuid[], uuid, jsonb), app_report_problem(uuid, text, jsonb),
  app_file_incident(uuid, uuid, text, text, uuid[], integer, jsonb),
  app_staff_case(uuid, integer, text[], text[], boolean, integer), app_take_case(uuid, integer, boolean, integer),
  app_release_case(uuid, integer), app_assign_case(uuid, integer, uuid), app_mark_needs_admin(uuid, integer),
  app_ask_customer(uuid, integer, text, boolean, boolean, integer), app_reply_case(uuid, integer, text, boolean, integer),
  app_add_case_note(uuid, text), app_apply_refund_decision(uuid, uuid, jsonb, text), app_decide_refund(uuid, uuid, integer, jsonb),
  app_create_staff_refund(uuid, uuid, jsonb, jsonb), app_retry_case_refund(uuid, integer, integer, integer),
  app_credit_instead(uuid, integer, text, timestamp(3), integer, integer), app_retry_auto_refund(uuid, integer, integer),
  app_remove_store_credit(uuid, text, text), app_issue_credit_leftover(uuid, text),
  app_decide_courier_report(uuid, uuid, integer, jsonb), app_close_incident(uuid, uuid, integer, jsonb),
  app_answer_order_help(uuid, integer, jsonb), app_settle_refund_payment(uuid, text, text, text),
  app_support_remind(uuid, timestamp(3)), app_support_close_no_reply(uuid, timestamp(3)), app_release_warning(uuid),
  app_support_photo_retention(integer), app_erase_own_support_data(), app_demo_bot_answer(uuid, text, timestamp(3), jsonb),
  app_reset_demo_f10(), app_customer_support_flags(uuid[]), app_courier_flags(uuid[]),
  app_support_set_due(uuid, timestamp(3), timestamp(3))
  FROM PUBLIC;
REVOKE ALL ON SEQUENCE "support_case_number_seq" FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    -- Helpers the policies call, and the entry points. The internal pieces stay owner-only.
    GRANT EXECUTE ON FUNCTION app_is_case_staff(), app_staff_sees_pool(text), app_caller_pool(),
      app_credit_ends_at(integer), app_order_refundable(uuid, integer, integer),
      app_file_refund_request(uuid, uuid, jsonb, uuid[], integer), app_file_order_help(uuid, uuid, text, text, text, jsonb),
      app_file_courier_report(uuid, uuid, "ReportCategory", text, uuid[], integer, jsonb),
      app_add_case_message(uuid, uuid, text, uuid[], timestamp(3)), app_withdraw_case(uuid, integer),
      app_report_problem(uuid, text, jsonb), app_file_incident(uuid, uuid, text, text, uuid[], integer, jsonb),
      app_take_case(uuid, integer, boolean, integer), app_release_case(uuid, integer), app_assign_case(uuid, integer, uuid),
      app_mark_needs_admin(uuid, integer), app_ask_customer(uuid, integer, text, boolean, boolean, integer),
      app_reply_case(uuid, integer, text, boolean, integer), app_add_case_note(uuid, text),
      app_decide_refund(uuid, uuid, integer, jsonb), app_create_staff_refund(uuid, uuid, jsonb, jsonb),
      app_retry_case_refund(uuid, integer, integer, integer), app_credit_instead(uuid, integer, text, timestamp(3), integer, integer),
      app_retry_auto_refund(uuid, integer, integer), app_remove_store_credit(uuid, text, text),
      app_issue_credit_leftover(uuid, text), app_decide_courier_report(uuid, uuid, integer, jsonb),
      app_close_incident(uuid, uuid, integer, jsonb), app_answer_order_help(uuid, integer, jsonb),
      app_settle_refund_payment(uuid, text, text, text), app_support_remind(uuid, timestamp(3)),
      app_support_close_no_reply(uuid, timestamp(3)), app_release_warning(uuid), app_support_photo_retention(integer),
      app_erase_own_support_data(), app_demo_bot_answer(uuid, text, timestamp(3), jsonb), app_reset_demo_f10(),
      app_customer_support_flags(uuid[]), app_courier_flags(uuid[]), app_support_set_due(uuid, timestamp(3), timestamp(3))
      TO foodz_app;
    REVOKE ALL ON "support_cases", "support_case_staff", "case_events", "case_messages", "case_message_staff",
      "case_notes", "case_photos", "refund_requests", "refund_request_lines", "order_help_requests", "partner_reports",
      "partner_incidents", "partner_warnings", "support_decisions", "support_decision_staff", "support_decision_lines",
      "refund_payments", support_case_directory, support_photo_directory FROM foodz_app;
    GRANT SELECT ON "support_cases", "support_case_staff", "case_events", "case_messages", "case_message_staff",
      "case_notes", "case_photos", "refund_requests", "refund_request_lines", "order_help_requests", "partner_reports",
      "partner_incidents", "partner_warnings", "support_decisions", "support_decision_staff", "support_decision_lines",
      "refund_payments", support_case_directory, support_photo_directory TO foodz_app;
    REVOKE ALL ON SEQUENCE "support_case_number_seq" FROM foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    -- Personal and money data stay out of analytics until F16 curates views.
    GRANT EXECUTE ON FUNCTION app_is_case_staff(), app_staff_sees_pool(text), app_caller_pool() TO foodz_readonly;
    REVOKE ALL ON "support_cases", "support_case_staff", "case_events", "case_messages", "case_message_staff",
      "case_notes", "case_photos", "refund_requests", "refund_request_lines", "order_help_requests", "partner_reports",
      "partner_incidents", "partner_warnings", "support_decisions", "support_decision_staff", "support_decision_lines",
      "refund_payments", support_case_directory, support_photo_directory FROM foodz_readonly;
    REVOKE ALL ON SEQUENCE "support_case_number_seq" FROM foodz_readonly;
  END IF;
END
$$;
