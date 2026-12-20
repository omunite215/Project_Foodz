-- F16: staff analytics, live queries over a view of the orders (brief §4, contract §1.3-§1.6,
-- §16.4). No rollup tables: every figure is an aggregate of `analytics_order_facts` plus the
-- delivery, coupon, campaign and ledger tables, filtered by store day through one index.

-- ---------------------------------------------------------------- whose orders count where

-- The orders policy, with its disjuncts in a cheaper order: staff and the platform are known
-- from the session alone, so they no longer run app_partner_delivers() (a query) for every row
-- they read before any filter. Who may read what is unchanged.
DROP POLICY orders_read ON "orders";
CREATE POLICY orders_read ON "orders" FOR SELECT
  USING (
    (app_is_operations() AND (NOT app_is_demo() OR app_shown_to_demo(user_id)))
    OR user_id = app_user_id()
    OR app_partner_delivers(id)
  );

-- F12 Z8.1's first-order predicate, asked once per order. Read as the owner, it's one probe of
-- the customer's placed orders (the index below); through the reader's row-level checks it read
-- every order of the customer, and ran their policy functions, for every order. It answers only
-- staff and the platform, and only whether this customer placed an order before this one.
CREATE OR REPLACE FUNCTION app_ordered_before(target_user uuid, target_order uuid, at timestamp(3))
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT CASE WHEN app_role() IN ('admin', 'support', 'content_editor', 'system') THEN EXISTS (
      SELECT 1 FROM orders p
      WHERE p.user_id = target_user AND p.id <> target_order AND p.placed_at IS NOT NULL
        AND p.status NOT IN ('CANCELLED', 'FAILED')
        AND p.placed_at < at
    ) END
  $$;

REVOKE ALL ON FUNCTION app_ordered_before(uuid, uuid, timestamp(3)) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_ordered_before(uuid, uuid, timestamp(3)) TO foodz_app;
  END IF;
END
$$;

-- ---------------------------------------------------------------- one row per order

-- Runs with the reader's rights (security_invoker), so row-level security on orders and the
-- tables it joins still applies. `ordered_at` is coalesce(placed_at, created_at), the indexed
-- expression: ranges filter on [app_store_day_start(from), app_store_day_start(to + 1)).
CREATE VIEW analytics_order_facts WITH (security_invoker = true) AS
SELECT
  o.id AS order_id,
  o.number,
  o.user_id,
  CASE WHEN o.placed_at IS NULL THEN o.created_at ELSE o.placed_at END AS ordered_at,
  app_store_date(coalesce(o.placed_at, o.created_at)) AS day,
  CASE
    WHEN o.status NOT IN ('CANCELLED', 'FAILED')
      AND ((o.payment_method = 'CARD' AND o.payment_status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'))
        OR (o.payment_method = 'CASH' AND o.delivered_at IS NOT NULL))
      THEN 'counted'
    WHEN o.status = 'CANCELLED'
      AND ((o.payment_method = 'CASH' AND o.placed_at IS NOT NULL)
        OR (o.payment_method = 'CARD' AND o.payment_status <> 'UNPAID'))
      THEN 'cancelled'
    WHEN o.payment_method = 'CARD' AND o.payment_status = 'UNPAID' THEN 'unfinished'
    WHEN o.placed_at IS NOT NULL THEN 'in-progress'
    ELSE 'unfinished'
  END AS state,
  o.payment_method::text AS payment_method,
  o.payment_status::text AS payment_status,
  o.status::text AS status,
  o.dispute_status::text AS dispute_status,
  o.subtotal_cents,
  o.discount_cents,
  o.delivery_fee_cents,
  o.delivery_discount_cents,
  o.tax_cents,
  o.tip_cents,
  o.total_cents,
  o.refunded_cents,
  o.credited_cents,
  o.coupon_id,
  (c.id IS NOT NULL AND NOT c.is_store_credit) AS coupon_public,
  coalesce(c.is_store_credit, false) AS coupon_store_credit,
  CASE WHEN c.id IS NOT NULL AND NOT c.is_store_credit THEN o.discount_cents ELSE 0 END
    AS code_discount_cents,
  CASE WHEN c.is_store_credit THEN o.discount_cents ELSE 0 END AS credit_spent_cents,
  r.status::text AS redemption_status,
  r.discount_cents AS redemption_discount_cents,
  o.placed_at,
  o.accepted_at,
  o.ready_at,
  o.picked_up_at,
  o.delivered_at,
  o.prep_minutes,
  o.arrival_to_minutes,
  CASE
    WHEN o.delivered_at IS NULL OR o.placed_at IS NULL OR o.arrival_to_minutes IS NULL THEN NULL
    ELSE o.delivered_at > o.placed_at + make_interval(mins => o.arrival_to_minutes)
  END AS late,
  CASE
    WHEN o.delivered_at IS NULL OR o.placed_at IS NULL THEN NULL
    ELSE floor(extract(epoch FROM (o.delivered_at - o.placed_at)) / 60 + 0.5)::int
  END AS door_minutes,
  -- F12 Z8.1's predicate, as coupon_use_directory has it.
  NOT app_ordered_before(o.user_id, o.id, coalesce(o.placed_at, o.created_at)) AS first_order,
  CASE
    WHEN o.status <> 'CANCELLED' THEN NULL
    WHEN o.cancel_reason IN ('customer', 'payment-expired', 'account-deleted', 'account-banned')
      THEN o.cancel_reason
    WHEN o.cancel_reason = 'kitchen-refused' THEN 'kitchen-refused:' || coalesce(o.cancel_code, 'other')
    WHEN o.cancel_reason = 'staff' AND o.picked_up_at IS NOT NULL
      THEN 'staff-after-pickup:' || coalesce(o.cancel_code, 'other')
    WHEN o.cancel_reason = 'staff' THEN 'staff:' || coalesce(o.cancel_code, 'other')
    ELSE coalesce(o.cancel_reason, 'other')
  END AS cancel_key,
  m.settled_cents AS settled_refund_cents,
  m.pending_cents AS pending_refund_cents,
  greatest(m.settled_cents, o.refunded_cents) AS card_refund_cents,
  CASE
    WHEN o.dispute_status = 'LOST'
      THEN greatest(0, o.total_cents - greatest(m.settled_cents, o.refunded_cents) - o.credited_cents)
    ELSE 0
  END AS lost_dispute_cents,
  greatest(m.settled_cents, o.refunded_cents) + o.credited_cents
    + CASE
        WHEN o.dispute_status = 'LOST'
          THEN greatest(0, o.total_cents - greatest(m.settled_cents, o.refunded_cents) - o.credited_cents)
        ELSE 0
      END AS given_back_cents,
  -- Contract §1.2: a demo account's order is never the store's; the demo admin reads sample and
  -- demo accounts' orders. A deleted account's order still counts for the store.
  NOT coalesce(u.is_demo, false) AS in_store_scope,
  coalesce(u.is_demo OR u.is_sample, false) AS in_demo_scope
FROM orders o
LEFT JOIN users u ON u.id = o.user_id
LEFT JOIN coupons c ON c.id = o.coupon_id
LEFT JOIN coupon_redemptions r ON r.order_id = o.id
CROSS JOIN LATERAL (
  SELECT
    coalesce(sum(rp.amount_cents) FILTER (WHERE rp.status IN ('SUCCEEDED', 'SAMPLE')), 0)::int
      AS settled_cents,
    coalesce(sum(rp.amount_cents) FILTER (WHERE rp.status = 'PENDING'), 0)::int AS pending_cents
  FROM refund_payments rp
  WHERE rp.order_id = o.id
) m;

-- The order's instant as a CASE, not coalesce(): row-level security lets only leakproof filters
-- run before its own checks, and Postgres counts coalesce() as possibly leaky but CASE as safe,
-- so only this form lets a range use the index instead of checking every order's policy first.
CREATE INDEX orders_analytics_day_idx ON "orders"
  ((CASE WHEN "placed_at" IS NULL THEN "created_at" ELSE "placed_at" END));

-- `first_order` asks, per order, whether its customer placed one before: one probe here.
CREATE INDEX orders_first_order_idx ON "orders" ("user_id", "placed_at")
  WHERE "placed_at" IS NOT NULL AND "status" NOT IN ('CANCELLED', 'FAILED');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    REVOKE ALL ON analytics_order_facts FROM foodz_app;
    GRANT SELECT ON analytics_order_facts TO foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON analytics_order_facts FROM foodz_readonly;
  END IF;
END
$$;
