import 'server-only';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import { Prisma } from '@/server/db/generated/client';
import type { IsoDate } from '@/lib/analytics/sections';
import type {
  CampaignFacts,
  CodeFacts,
  CustomerCounts,
  DayFacts,
  DishFacts,
  DoorMinutes,
} from './shape';

/*
 * The overview's reads (F16 brief §5): live aggregates over `analytics_order_facts` and the
 * delivery, coupon, campaign and ledger tables. They run as the platform after the wrapper's
 * permission check, so the scope comes from the actor (`demo`), never from the input: the
 * store's figures leave demo accounts out, the demo admin's hold only sample and demo ones.
 * Ranges filter on the indexed `ordered_at` between two store midnights.
 */

export interface Window {
  from: IsoDate;
  to: IsoDate;
  /** The UTC instants of the first day's midnight and the midnight after the last. */
  start: Date;
  end: Date;
}

const inScope = (demo: boolean) =>
  demo ? Prisma.sql`f.in_demo_scope` : Prisma.sql`f.in_store_scope`;

const inWindow = (window: Window) => Prisma.sql`
  f.ordered_at >= ${window.start}::timestamp(3) AND f.ordered_at < ${window.end}::timestamp(3)`;

/** The pool rule for deliveries, sessions and ledger days (contract §1.2). */
const poolScope = (demo: boolean, pool: Prisma.Sql, userId: Prisma.Sql) =>
  demo
    ? Prisma.sql`(${pool} = 'DEMO' OR app_shown_to_demo(${userId}))`
    : Prisma.sql`${pool} <> 'DEMO'`;

/**
 * The reads are small aggregates whose plans look costly to Postgres (the view's per-order
 * subqueries), so it would compile them with JIT first: hundreds of milliseconds for a query
 * that runs in tens. Off for this transaction only. Each statement also stops after 5 s on the
 * server (security M1): the transaction's own timeout only abandons it on the client side, and
 * the statement would keep a pooled connection busy.
 */
export async function limitRead(ctx: DbContext) {
  await db(ctx).$queryRaw`
    SELECT set_config('jit', 'off', true), set_config('statement_timeout', '5s', true)`;
}

/** Postgres cancelled the statement at `statement_timeout` (SQLSTATE 57014). */
export function cancelledByTimeout(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 5) return false;
  const field = (key: string): unknown => Reflect.get(error, key);
  if (field('code') === '57014' || field('originalCode') === '57014') return true;
  const message = field('message');
  if (typeof message === 'string' && message.includes('statement timeout')) return true;
  return ['cause', 'meta', 'driverAdapterError'].some((key) =>
    cancelledByTimeout(field(key), depth + 1),
  );
}

export async function storeClock(ctx: DbContext) {
  const rows = await db(ctx).$queryRaw<{ today: string; now: Date; zone: string }[]>`
    SELECT app_store_date(app_now())::text AS today, app_now() AS now, app_store_zone() AS zone`;
  const row = rows[0];
  if (!row) throw new Error('store clock unavailable');
  return row;
}

/** The first store day with an order in the scope, or null on a fresh install. */
export async function firstDay(ctx: DbContext, demo: boolean): Promise<IsoDate | null> {
  const scope = inScope(demo);
  // Ordered by the indexed expression, so the first match ends the scan.
  const rows = await db(ctx).$queryRaw<{ day: string }[]>`
    SELECT app_store_date(f.ordered_at)::text AS day
    FROM analytics_order_facts f
    WHERE ${scope}
    ORDER BY f.ordered_at
    LIMIT 1`;
  return rows[0]?.day ?? null;
}

/** The UTC instants of store midnights, in the order asked. */
export async function midnights(ctx: DbContext, dates: readonly IsoDate[]): Promise<Date[]> {
  const rows = await db(ctx).$queryRaw<{ at: Date }[]>`
    SELECT app_store_day_start(d) AS at
    FROM unnest(${[...dates]}::date[]) WITH ORDINALITY AS t(d, n)
    ORDER BY n`;
  return rows.map((row) => row.at);
}

/** One row per store day with an order: every count and sum the order sections use. */
export function dayFacts(ctx: DbContext, demo: boolean, window: Window): Promise<DayFacts[]> {
  return db(ctx).$queryRaw<DayFacts[]>`
    SELECT f.day::text AS day,
      count(*) FILTER (WHERE f.state = 'counted')::int AS orders,
      count(*) FILTER (WHERE f.state = 'counted' AND f.payment_method = 'CARD')::int AS "cardOrders",
      count(*) FILTER (WHERE f.state = 'counted' AND f.payment_method = 'CASH')::int AS "cashOrders",
      count(*) FILTER (WHERE f.state = 'counted' AND f.first_order)::int AS "firstOrders",
      coalesce(sum(f.subtotal_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS food,
      coalesce(sum(f.code_discount_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "codeDiscounts",
      coalesce(sum(f.delivery_fee_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "deliveryFees",
      coalesce(sum(f.delivery_fee_cents - f.delivery_discount_cents)
        FILTER (WHERE f.state = 'counted'), 0)::int AS "deliveryCharged",
      coalesce(sum(f.tax_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS tax,
      coalesce(sum(f.tip_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS tips,
      coalesce(sum(f.total_cents) FILTER (WHERE f.state = 'counted' AND f.payment_method = 'CARD'), 0)::int AS card,
      coalesce(sum(f.total_cents) FILTER (WHERE f.state = 'counted' AND f.payment_method = 'CASH'), 0)::int AS cash,
      coalesce(sum(f.credit_spent_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "creditSpent",
      count(*) FILTER (WHERE f.state = 'counted' AND f.credit_spent_cents > 0)::int AS "creditSpentOrders",
      coalesce(sum(f.card_refund_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "cardRefunds",
      count(*) FILTER (WHERE f.state = 'counted' AND f.card_refund_cents > 0)::int AS "cardRefundOrders",
      coalesce(sum(f.credited_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "creditGiven",
      count(*) FILTER (WHERE f.state = 'counted' AND f.credited_cents > 0)::int AS "creditGivenOrders",
      coalesce(sum(f.lost_dispute_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "lostDisputes",
      coalesce(sum(f.given_back_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "givenBack",
      count(*) FILTER (WHERE f.state = 'counted' AND f.given_back_cents > 0)::int AS "givenBackOrders",
      count(*) FILTER (WHERE f.state = 'cancelled')::int AS cancelled,
      coalesce(sum(f.total_cents) FILTER (WHERE f.state = 'cancelled'), 0)::int AS "cancelledWorth",
      count(*) FILTER (WHERE f.state = 'unfinished')::int AS unfinished,
      count(*) FILTER (WHERE f.state = 'counted' AND f.delivered_at IS NOT NULL)::int AS delivered,
      count(*) FILTER (WHERE f.state = 'counted' AND f.late = false)::int AS "onTime",
      count(*) FILTER (WHERE f.state = 'counted' AND f.late)::int AS late,
      count(*) FILTER (WHERE f.state = 'cancelled' AND f.cancel_key LIKE 'kitchen-refused:%')::int AS refused,
      count(*) FILTER (WHERE f.state = 'in-progress')::int AS "onTheWay",
      coalesce(sum(f.total_cents) FILTER (WHERE f.state = 'in-progress'), 0)::int AS "onTheWayCents",
      count(*) FILTER (WHERE f.state = 'counted' AND f.pending_refund_cents > 0)::int AS "pendingRefunds",
      coalesce(sum(f.pending_refund_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "pendingRefundCents"
    FROM analytics_order_facts f
    WHERE ${inScope(demo)} AND ${inWindow(window)}
    GROUP BY f.day
    ORDER BY f.day`;
}

/** Distinct customers with a counted order, and how many had ordered before the range. */
export async function customerCounts(
  ctx: DbContext,
  demo: boolean,
  window: Window,
): Promise<CustomerCounts> {
  const rows = await db(ctx).$queryRaw<CustomerCounts[]>`
    SELECT count(DISTINCT f.user_id)::int AS customers,
      count(DISTINCT f.user_id) FILTER (WHERE NOT f.first_order)::int AS returning
    FROM analytics_order_facts f
    WHERE ${inScope(demo)} AND ${inWindow(window)} AND f.state = 'counted'`;
  return rows[0] ?? { customers: 0, returning: 0 };
}

/** Cancelled orders by reason key (contract §1.3). */
export function cancelReasons(ctx: DbContext, demo: boolean, window: Window) {
  return db(ctx).$queryRaw<{ reason: string; orders: number }[]>`
    SELECT f.cancel_key AS reason, count(*)::int AS orders
    FROM analytics_order_facts f
    WHERE ${inScope(demo)} AND ${inWindow(window)} AND f.state = 'cancelled'
    GROUP BY f.cancel_key`;
}

/** Placed-to-door minutes of every counted, delivered order. */
export function doorMinutes(ctx: DbContext, demo: boolean, window: Window): Promise<DoorMinutes[]> {
  return db(ctx).$queryRaw<DoorMinutes[]>`
    SELECT f.day::text AS day, f.door_minutes AS minutes
    FROM analytics_order_facts f
    WHERE ${inScope(demo)} AND ${inWindow(window)} AND f.state = 'counted'
      AND f.door_minutes IS NOT NULL`;
}

/** Public codes used on counted orders, and Used ones on cash orders still on their way. */
export function codeFacts(ctx: DbContext, demo: boolean, window: Window): Promise<CodeFacts[]> {
  return db(ctx).$queryRaw<CodeFacts[]>`
    SELECT c.id::text AS "couponId", c.code, c.first_order_only AS "firstOrderOnly",
      count(*) FILTER (WHERE f.state = 'counted')::int AS uses,
      coalesce(sum(f.redemption_discount_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "gaveAway",
      count(*) FILTER (WHERE f.state = 'counted' AND f.first_order)::int AS "firstOrders",
      coalesce(sum(f.total_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS paid,
      coalesce(sum(f.given_back_cents) FILTER (WHERE f.state = 'counted'), 0)::int AS "givenBack",
      count(*) FILTER (WHERE f.state = 'in-progress')::int AS "onTheWay",
      coalesce(sum(f.total_cents) FILTER (WHERE f.state = 'in-progress'), 0)::int AS "onTheWayCents"
    FROM analytics_order_facts f
    JOIN coupons c ON c.id = f.coupon_id
    WHERE ${inScope(demo)} AND ${inWindow(window)} AND f.coupon_public
      AND f.redemption_status = 'REDEEMED' AND f.state IN ('counted', 'in-progress')
    GROUP BY c.id, c.code, c.first_order_only`;
}

/**
 * Campaigns live at any time in the range (F12's start and end, an early end, never after
 * now), clipped to it, with their code's uses and their featured dishes sold while live.
 */
export function campaignFacts(
  ctx: DbContext,
  demo: boolean,
  window: Window,
): Promise<CampaignFacts[]> {
  return db(ctx).$queryRaw<CampaignFacts[]>`
    WITH live AS (
      SELECT c.id, c.title, c.placement::text AS placement, c.coupon_id, cp.code,
        greatest(c.starts_at, ${window.start}::timestamp(3)) AS live_from,
        least(c.ends_at, c.ended_early_at, ${window.end}::timestamp(3), app_now())
          AS live_to
      FROM campaigns c
      LEFT JOIN coupons cp ON cp.id = c.coupon_id
      WHERE c.published_at IS NOT NULL AND c.starts_at IS NOT NULL AND c.ends_at IS NOT NULL
    )
    SELECT l.id::text AS id, l.title, l.placement,
      app_store_date(l.live_from)::text AS "firstDay",
      app_store_date(l.live_to - interval '1 millisecond')::text AS "lastDay",
      l.coupon_id::text AS "couponId", l.code,
      coalesce(u.uses, 0) AS uses, coalesce(u.gave_away, 0) AS "gaveAway",
      coalesce(u.first_orders, 0) AS "firstOrders", coalesce(u.paid, 0) AS paid,
      (SELECT count(*)::int FROM "_CampaignToMenuItem" cm WHERE cm."A" = l.id) AS "featuredDishes",
      coalesce(d.quantity, 0) AS "featuredQuantity", coalesce(d.orders, 0) AS "featuredOrders"
    FROM live l
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS uses,
        coalesce(sum(f.redemption_discount_cents), 0)::int AS gave_away,
        count(*) FILTER (WHERE f.first_order)::int AS first_orders,
        coalesce(sum(f.total_cents), 0)::int AS paid
      FROM analytics_order_facts f
      WHERE f.coupon_id = l.coupon_id AND ${inScope(demo)} AND f.state = 'counted'
        AND f.redemption_status = 'REDEEMED'
        AND f.ordered_at >= l.live_from AND f.ordered_at < l.live_to
    ) u ON true
    LEFT JOIN LATERAL (
      SELECT coalesce(sum(oi.quantity), 0)::int AS quantity, count(DISTINCT f.order_id)::int AS orders
      FROM analytics_order_facts f
      JOIN order_items oi ON oi.order_id = f.order_id
      JOIN "_CampaignToMenuItem" cm ON cm."B" = oi.menu_item_id AND cm."A" = l.id
      WHERE ${inScope(demo)} AND f.state = 'counted'
        AND f.ordered_at >= l.live_from AND f.ordered_at < l.live_to
    ) d ON true
    WHERE l.live_from < l.live_to
    ORDER BY l.live_from, l.title`;
}

/** Every dish sold on counted orders in the range (item sales before discounts, A224.2). */
export function dishFacts(ctx: DbContext, demo: boolean, window: Window): Promise<DishFacts[]> {
  return db(ctx).$queryRaw<DishFacts[]>`
    SELECT m.id::text AS id, m.title AS name, m.cuisine::text AS cuisine,
      sum(oi.quantity)::int AS sold,
      sum(oi.unit_price_cents * oi.quantity)::int AS "itemSales",
      count(DISTINCT f.order_id)::int AS orders
    FROM analytics_order_facts f
    JOIN order_items oi ON oi.order_id = f.order_id
    JOIN menu_items m ON m.id = oi.menu_item_id
    WHERE ${inScope(demo)} AND ${inWindow(window)} AND f.state = 'counted'
    GROUP BY m.id, m.title, m.cuisine
    LIMIT 500`;
}

// ------------------------------------------------------------------ couriers (contract §1.7)

export interface CourierRows {
  sessions: { partnerId: string; name: string; startedAt: Date; endedAt: Date | null }[];
  deliveries: { partnerId: string; name: string; day: IsoDate; roadSeconds: number | null }[];
  ledger: {
    partnerId: string;
    name: string;
    day: IsoDate;
    deliveries: number;
    deliveryPayCents: number;
    tipsCents: number;
    adjustmentsCents: number;
  }[];
}

/**
 * Courier figures follow time: what happened between the range's first and last midnight, in
 * three reads (online sessions, deliveries delivered, ledger days), each with the courier's name.
 */
export async function courierRows(
  ctx: DbContext,
  demo: boolean,
  window: Window,
): Promise<CourierRows> {
  const sessions = await db(ctx).$queryRaw<CourierRows['sessions']>`
    SELECT s.partner_id::text AS "partnerId", u.name, s.started_at AS "startedAt",
      s.ended_at AS "endedAt"
    FROM partner_online_sessions s
    JOIN delivery_partners dp ON dp.id = s.partner_id
    JOIN users u ON u.id = dp.user_id
    WHERE s.started_at < ${window.end}::timestamp(3)
      AND (s.ended_at IS NULL OR s.ended_at > ${window.start}::timestamp(3))
      AND ${poolScope(demo, Prisma.sql`s.pool`, Prisma.sql`dp.user_id`)}`;
  const deliveries = await db(ctx).$queryRaw<CourierRows['deliveries']>`
    SELECT d.partner_id::text AS "partnerId", u.name, app_store_date(d.delivered_at)::text AS day,
      CASE WHEN d.picked_up_at IS NULL THEN NULL
        ELSE extract(epoch FROM (d.delivered_at - d.picked_up_at))::int END AS "roadSeconds"
    FROM deliveries d
    JOIN delivery_partners dp ON dp.id = d.partner_id
    JOIN users u ON u.id = dp.user_id
    WHERE d.status = 'DELIVERED' AND d.delivered_at >= ${window.start}::timestamp(3)
      AND d.delivered_at < ${window.end}::timestamp(3)
      AND ${poolScope(demo, Prisma.sql`d.pool`, Prisma.sql`dp.user_id`)}`;
  const ledger = await db(ctx).$queryRaw<CourierRows['ledger']>`
    SELECT l.partner_id::text AS "partnerId", u.name, l.day::text AS day,
      sum(l.deliveries)::int AS deliveries,
      sum(l.delivery_pay_cents)::float8 AS "deliveryPayCents", sum(l.tips_cents)::float8 AS "tipsCents",
      sum(l.adjustments_cents)::float8 AS "adjustmentsCents"
    FROM partner_ledger_days l
    JOIN delivery_partners dp ON dp.id = l.partner_id
    JOIN users u ON u.id = dp.user_id
    WHERE l.day >= ${window.from}::date AND l.day <= ${window.to}::date
      AND ${poolScope(demo, Prisma.sql`l.pool`, Prisma.sql`dp.user_id`)}
    GROUP BY l.partner_id, u.name, l.day`;
  return { sessions, deliveries, ledger };
}
