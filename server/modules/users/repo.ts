import 'server-only';
import { Prisma } from '@/server/db/generated/client';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import type { SearchKinds } from './rules';
import type { UserFlag, UsersQuery } from './schema';

/*
 * The users module's data access: staff reads go through the masking views, writes through the
 * F11 definer functions (contract §20.3). Every query lists its columns.
 */

export type Outcome = { outcome: string } & Record<string, unknown>;

const first = (rows: { r: Outcome | null }[]): Outcome => rows[0]?.r ?? { outcome: 'not-found' };

const OPEN_STATUSES = Prisma.sql`('PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'PICKED_UP')`;

// ------------------------------------------------------------------ one account

export interface AccountRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  partnerId: string | null;
  partnerStatus: string | null;
  isDemo: boolean;
  isSample: boolean;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  createdAt: Date;
  lastSeenAt: Date | null;
  version: number;
  banId: string | null;
  banState: 'PENDING' | 'ACTIVE' | null;
  banStartsAt: Date | null;
  banEndsAt: Date | null;
  banBannedBy: string | null;
  banCreatedAt: Date | null;
  banCapAt: Date | null;
  banOrderId: string | null;
  banOrderNumber: string | null;
  deliveredOrders: number;
  deliveries: number | null;
  casesHeld: number;
  masked: boolean;
}

const ACCOUNT_COLUMNS = Prisma.sql`
  d.id::text AS id, d.name, d.email, d.phone, d.role, d.partner_id::text AS "partnerId",
  d.partner_status AS "partnerStatus", d.is_demo AS "isDemo", d.is_sample AS "isSample",
  d.email_verified AS "emailVerified", d.two_factor_enabled AS "twoFactorEnabled",
  d.created_at AS "createdAt", d.last_seen_at AS "lastSeenAt", d.account_version AS version,
  d.ban_id::text AS "banId", d.ban_state AS "banState", d.ban_starts_at AS "banStartsAt",
  d.ban_ends_at AS "banEndsAt", d.ban_banned_by::text AS "banBannedBy", d.ban_created_at AS "banCreatedAt",
  d.ban_cap_at AS "banCapAt", d.ban_order_id::text AS "banOrderId", d.ban_order_number AS "banOrderNumber",
  d.delivered_orders AS "deliveredOrders", d.deliveries, d.cases_held AS "casesHeld", d.masked`;

export async function findAccount(ctx: DbContext, userId: string): Promise<AccountRow | null> {
  const rows = await db(ctx).$queryRaw<AccountRow[]>`
    SELECT ${ACCOUNT_COLUMNS} FROM user_account_directory d WHERE d.id = ${userId}::uuid`;
  return rows[0] ?? null;
}

export interface TargetExtras {
  activeAdmin: boolean;
  otherActiveAdmins: number;
  orderInProgress: string | null;
  carrying: string | null;
  carryingDeliveryId: string | null;
  online: boolean;
  deleted: boolean;
}

/** What the access table needs beyond the directory row (A94, A96.2, A97.2). */
export async function findTargetExtras(ctx: DbContext, userId: string): Promise<TargetExtras> {
  const rows = await db(ctx).$queryRaw<TargetExtras[]>`
    SELECT app_is_active_admin(u.id) AS "activeAdmin",
      (SELECT count(*) FROM users a WHERE a.role = 'admin' AND a.id <> u.id AND app_is_active_admin(a.id))::int AS "otherActiveAdmins",
      (SELECT o.number FROM orders o WHERE o.user_id = u.id AND o.status::text IN ${OPEN_STATUSES}
        ORDER BY o.created_at LIMIT 1) AS "orderInProgress",
      (SELECT o.number FROM deliveries dl JOIN orders o ON o.id = dl.order_id
        WHERE dl.partner_id = p.id AND dl.status = 'PICKED_UP' LIMIT 1) AS carrying,
      (SELECT dl.id::text FROM deliveries dl WHERE dl.partner_id = p.id AND dl.status = 'PICKED_UP' LIMIT 1) AS "carryingDeliveryId",
      coalesce(p.is_online, false) AS online,
      u.deleted_at IS NOT NULL AS deleted
    FROM users u LEFT JOIN delivery_partners p ON p.user_id = u.id
    WHERE u.id = ${userId}::uuid`;
  return (
    rows[0] ?? {
      activeAdmin: false,
      otherActiveAdmins: 0,
      orderInProgress: null,
      carrying: null,
      carryingDeliveryId: null,
      online: false,
      deleted: true,
    }
  );
}

// ------------------------------------------------------------------ the preview's facts (A88.2)

export interface OpenOrderRow {
  orderId: string;
  number: string;
  status: string;
  paymentMethod: 'CASH' | 'CARD';
  paymentStatus: string;
  totalCents: number;
  refundedCents: number;
  cardBrand: string | null;
  cardLast4: string | null;
  isSample: boolean;
  deliveryStatus: string | null;
  courierName: string | null;
  createdAt: Date;
}

export async function openOrders(ctx: DbContext, userId: string): Promise<OpenOrderRow[]> {
  return db(ctx).$queryRaw<OpenOrderRow[]>`
    SELECT o.id::text AS "orderId", o.number, o.status::text AS status, o.payment_method::text AS "paymentMethod",
      o.payment_status::text AS "paymentStatus", o.total_cents AS "totalCents", o.refunded_cents AS "refundedCents",
      o.card_brand AS "cardBrand", o.card_last4 AS "cardLast4", o.number LIKE 'S%' AS "isSample",
      d.status::text AS "deliveryStatus", pu.name AS "courierName", o.created_at AS "createdAt"
    FROM orders o
    LEFT JOIN deliveries d ON d.order_id = o.id
    LEFT JOIN delivery_partners p ON p.id = d.partner_id
    LEFT JOIN users pu ON pu.id = p.user_id
    WHERE o.user_id = ${userId}::uuid AND o.status::text IN ${OPEN_STATUSES}
    ORDER BY o.created_at, o.id`;
}

export interface CourierFacts {
  partnerId: string;
  status: string;
  online: boolean;
  offers: { offerId: string; orderId: string; number: string }[];
  beforePickup: { deliveryId: string; orderId: string; number: string }[];
  carrying: { deliveryId: string; orderId: string; number: string; pickedUpAt: Date | null } | null;
  balanceCents: number;
  holdingCents: number;
}

export async function courierFacts(ctx: DbContext, userId: string): Promise<CourierFacts | null> {
  const partner = await db(ctx).$queryRaw<
    {
      partnerId: string;
      status: string;
      online: boolean;
      balanceCents: number;
      holdingCents: number;
    }[]
  >`
    SELECT p.id::text AS "partnerId", p.status::text AS status, p.is_online AS online,
      coalesce(l.balance_cents, 0)::int AS "balanceCents", coalesce(l.holding_cents, 0)::int AS "holdingCents"
    FROM delivery_partners p LEFT JOIN partner_ledgers l ON l.partner_id = p.id
    WHERE p.user_id = ${userId}::uuid`;
  const row = partner[0];
  if (!row) return null;
  const offers = await db(ctx).$queryRaw<CourierFacts['offers']>`
    SELECT f.id::text AS "offerId", d.order_id::text AS "orderId", o.number
    FROM delivery_offers f JOIN deliveries d ON d.id = f.delivery_id JOIN orders o ON o.id = d.order_id
    WHERE f.partner_id = ${row.partnerId}::uuid AND f.status = 'PENDING'
    ORDER BY f.id`;
  const held = await db(ctx).$queryRaw<
    {
      deliveryId: string;
      orderId: string;
      number: string;
      status: string;
      pickedUpAt: Date | null;
    }[]
  >`
    SELECT d.id::text AS "deliveryId", d.order_id::text AS "orderId", o.number, d.status::text AS status,
      d.picked_up_at AS "pickedUpAt"
    FROM deliveries d JOIN orders o ON o.id = d.order_id
    WHERE d.partner_id = ${row.partnerId}::uuid AND d.status IN ('ASSIGNED', 'AT_RESTAURANT', 'PICKED_UP')
    ORDER BY d.id`;
  const carried = held.find((d) => d.status === 'PICKED_UP');
  return {
    ...row,
    offers,
    beforePickup: held
      .filter((d) => d.status !== 'PICKED_UP')
      .map(({ deliveryId, orderId, number }) => ({ deliveryId, orderId, number })),
    carrying: carried
      ? {
          deliveryId: carried.deliveryId,
          orderId: carried.orderId,
          number: carried.number,
          pickedUpAt: carried.pickedUpAt,
        }
      : null,
  };
}

export interface AccountCounts {
  devicesToday: number;
  staffSignedIn: boolean;
  creditCents: number;
  ratings: number;
  ratingsAverage: number | null;
  favorites: number;
  casesFiled: { caseId: string; number: number }[];
  casesHeld: { caseId: string; number: number }[];
}

export async function accountCounts(ctx: DbContext, userId: string): Promise<AccountCounts> {
  const rows = await db(ctx).$queryRaw<Omit<AccountCounts, 'casesFiled' | 'casesHeld'>[]>`
    SELECT
      (SELECT count(*) FROM sessions s WHERE s.user_id = ${userId}::uuid AND s.expires_at > app_now()
        AND s.updated_at > app_now() - interval '24 hours')::int AS "devicesToday",
      EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = ${userId}::uuid AND s.expires_at > app_now()
        AND s.created_at > app_now() - interval '12 hours') AS "staffSignedIn",
      (SELECT coalesce(sum(c.value), 0) FROM coupons c
        WHERE c.owner_user_id = ${userId}::uuid AND c.is_store_credit AND c.is_active AND c.removed_at IS NULL
          AND c.used_count = 0 AND (c.ends_at IS NULL OR c.ends_at > app_now()))::int AS "creditCents",
      ((SELECT count(*) FROM reviews r WHERE r.user_id = ${userId}::uuid AND r.status = 'PUBLISHED')
        + (SELECT count(*) FROM partner_ratings r WHERE r.user_id = ${userId}::uuid AND r.status = 'PUBLISHED'))::int AS ratings,
      (SELECT avg(x.rating)::float FROM (
        SELECT rating FROM reviews WHERE user_id = ${userId}::uuid
        UNION ALL SELECT rating FROM partner_ratings WHERE user_id = ${userId}::uuid) x) AS "ratingsAverage",
      (SELECT count(*) FROM favorites f WHERE f.user_id = ${userId}::uuid)::int AS favorites`;
  const filed = await db(ctx).$queryRaw<{ caseId: string; number: bigint }[]>`
    SELECT s.id::text AS "caseId", s.number FROM support_cases s
    WHERE s.customer_id = ${userId}::uuid AND NOT app_case_is_closed(s.status) ORDER BY s.number`;
  const held = await db(ctx).$queryRaw<{ caseId: string; number: bigint }[]>`
    SELECT s.id::text AS "caseId", s.number FROM support_case_staff st JOIN support_cases s ON s.id = st.case_id
    WHERE st.holder_id = ${userId}::uuid AND NOT app_case_is_closed(s.status) ORDER BY s.number`;
  const base = rows[0] ?? {
    devicesToday: 0,
    staffSignedIn: false,
    creditCents: 0,
    ratings: 0,
    ratingsAverage: null,
    favorites: 0,
  };
  return {
    ...base,
    casesFiled: filed.map((c) => ({ caseId: c.caseId, number: Number(c.number) })),
    casesHeld: held.map((c) => ({ caseId: c.caseId, number: Number(c.number) })),
  };
}

export interface CaseForBan {
  caseId: string;
  number: number;
  kind: string;
  partnerUserId: string | null;
  partnerName: string | null;
  orderUserId: string | null;
  orderNumber: string;
  customerName: string | null;
  category: string | null;
}

export async function findCaseForBan(ctx: DbContext, caseId: string): Promise<CaseForBan | null> {
  const rows = await db(ctx).$queryRaw<(Omit<CaseForBan, 'number'> & { number: bigint })[]>`
    SELECT s.id::text AS "caseId", s.number, s.kind, pu.id::text AS "partnerUserId", pu.name AS "partnerName",
      o.user_id::text AS "orderUserId",
      o.number AS "orderNumber", cu.name AS "customerName", pr.category::text AS category
    FROM support_cases s
    JOIN orders o ON o.id = s.order_id
    LEFT JOIN delivery_partners p ON p.id = s.partner_id
    LEFT JOIN users pu ON pu.id = p.user_id
    LEFT JOIN users cu ON cu.id = o.user_id
    LEFT JOIN partner_reports pr ON pr.case_id = s.id
    WHERE s.id = ${caseId}::uuid`;
  const row = rows[0];
  return row ? { ...row, number: Number(row.number) } : null;
}

// ------------------------------------------------------------------ writes (definer functions)

export async function lockAccount(
  ctx: DbContext,
  userId: string,
  expected: number,
): Promise<Outcome> {
  return first(await db(ctx).$queryRaw`SELECT app_lock_account(${userId}::uuid, ${expected}) AS r`);
}

export async function banUser(ctx: DbContext, payload: Record<string, unknown>): Promise<Outcome> {
  return first(
    await db(ctx).$queryRaw`SELECT app_ban_user(${JSON.stringify(payload)}::jsonb) AS r`,
  );
}

export async function undoBan(
  ctx: DbContext,
  banId: string,
  expected: number,
  windowMinutes: number,
) {
  return first(
    await db(ctx)
      .$queryRaw`SELECT app_undo_ban(${banId}::uuid, ${expected}, ${windowMinutes}) AS r`,
  );
}

export async function cancelPendingBan(ctx: DbContext, banId: string, expected: number) {
  return first(
    await db(ctx).$queryRaw`SELECT app_cancel_pending_ban(${banId}::uuid, ${expected}) AS r`,
  );
}

export async function liftBan(
  ctx: DbContext,
  banId: string,
  expected: number,
  note: string | null,
) {
  return first(
    await db(ctx).$queryRaw`SELECT app_lift_ban(${banId}::uuid, ${expected}, ${note}) AS r`,
  );
}

export async function changeBan(
  ctx: DbContext,
  banId: string,
  expected: number,
  payload: Record<string, unknown>,
) {
  return first(
    await db(ctx)
      .$queryRaw`SELECT app_change_ban(${banId}::uuid, ${expected}, ${JSON.stringify(payload)}::jsonb) AS r`,
  );
}

export async function signOutEverywhere(ctx: DbContext, userId: string, expected: number) {
  return first(
    await db(ctx).$queryRaw`SELECT app_sign_out_everywhere(${userId}::uuid, ${expected}) AS r`,
  );
}

export async function changeRole(
  ctx: DbContext,
  userId: string,
  from: string,
  to: string,
  expected: number,
) {
  return first(
    await db(ctx)
      .$queryRaw`SELECT app_change_role(${userId}::uuid, ${from}, ${to}, ${expected}) AS r`,
  );
}

export async function markReportBanned(ctx: DbContext, caseId: string, banId: string) {
  await db(ctx).$executeRaw`SELECT app_mark_report_banned(${caseId}::uuid, ${banId}::uuid)`;
}

// ------------------------------------------------------------------ the platform's steps

export interface BanRow {
  id: string;
  userId: string;
  state: 'PENDING' | 'ACTIVE' | 'ENDED';
  reason: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  startsAfterDeliveryId: string | null;
  pendingCapAt: Date | null;
  howEnded: string | null;
  bannedBy: string | null;
  bannedByName: string;
  bannedByRole: string;
  version: number;
  createdAt: Date;
}

const BAN_COLUMNS = Prisma.sql`
  b.id::text AS id, b.user_id::text AS "userId", b.state, b.reason, b.starts_at AS "startsAt", b.ends_at AS "endsAt",
  b.starts_after_delivery_id::text AS "startsAfterDeliveryId", b.pending_cap_at AS "pendingCapAt",
  b.how_ended AS "howEnded", b.banned_by::text AS "bannedBy", b.banned_by_name AS "bannedByName",
  b.banned_by_role AS "bannedByRole", b.version, b.created_at AS "createdAt"`;

export async function findBan(ctx: DbContext, banId: string): Promise<BanRow | null> {
  const rows = await db(ctx).$queryRaw<
    BanRow[]
  >`SELECT ${BAN_COLUMNS} FROM user_bans b WHERE b.id = ${banId}::uuid`;
  return rows[0] ?? null;
}

export async function findBans(ctx: DbContext, banIds: readonly string[]): Promise<BanRow[]> {
  if (banIds.length === 0) return [];
  return db(ctx).$queryRaw<BanRow[]>`
    SELECT ${BAN_COLUMNS} FROM user_bans b WHERE b.id = ANY(${[...banIds]}::uuid[])`;
}

export async function findPendingBanForDelivery(
  ctx: DbContext,
  deliveryId: string,
): Promise<BanRow | null> {
  const rows = await db(ctx).$queryRaw<BanRow[]>`
    SELECT ${BAN_COLUMNS} FROM user_bans b
    WHERE b.starts_after_delivery_id = ${deliveryId}::uuid AND b.state = 'PENDING'`;
  return rows[0] ?? null;
}

export async function startPendingBan(
  ctx: DbContext,
  banId: string,
  how: string,
  effects: unknown[],
) {
  return first(
    await db(ctx)
      .$queryRaw`SELECT app_start_pending_ban(${banId}::uuid, ${how}, ${JSON.stringify(effects)}::jsonb) AS r`,
  );
}

export async function expireBan(ctx: DbContext, banId: string, version: number | null) {
  return first(
    await db(ctx).$queryRaw`SELECT app_expire_ban(${banId}::uuid, ${version}::integer) AS r`,
  );
}

export async function expireBanIfDue(ctx: DbContext, userId: string) {
  return first(await db(ctx).$queryRaw`SELECT app_expire_ban_if_due(${userId}::uuid) AS r`);
}

export interface EffectRow {
  id: string;
  banId: string;
  phase: 'start' | 'end';
  kind: string;
  targetKey: string;
  state: 'pending' | 'done' | 'failed' | 'skipped';
  detail: Record<string, unknown>;
  failureCode: string | null;
  plannedAt: Date;
  settledAt: Date | null;
}

export async function effectsOf(
  ctx: DbContext,
  banId: string,
  phase: 'start' | 'end',
): Promise<EffectRow[]> {
  return db(ctx).$queryRaw<EffectRow[]>`
    SELECT e.id::text AS id, e.ban_id::text AS "banId", e.phase, e.kind, e.target_key AS "targetKey", e.state,
      e.detail, e.failure_code AS "failureCode", e.planned_at AS "plannedAt", e.settled_at AS "settledAt"
    FROM user_ban_effects e WHERE e.ban_id = ${banId}::uuid AND e.phase = ${phase}
    ORDER BY e.planned_at, e.id`;
}

export async function planEffect(
  ctx: DbContext,
  banId: string,
  phase: 'start' | 'end',
  kind: string,
  targetKey: string,
  detail: Record<string, unknown>,
): Promise<string> {
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT app_plan_ban_effect(${banId}::uuid, ${phase}, ${kind}, ${targetKey}, ${JSON.stringify(detail)}::jsonb)::text AS id`;
  return rows[0]?.id ?? '';
}

export async function settleEffect(
  ctx: DbContext,
  effectId: string,
  state: 'done' | 'failed' | 'skipped',
  detail: Record<string, unknown>,
  failure: string | null,
) {
  await db(ctx).$executeRaw`
    SELECT app_ban_effect_settle(${effectId}::uuid, ${state}, ${JSON.stringify(detail)}::jsonb, ${failure})`;
}

export async function findEffect(ctx: DbContext, effectId: string): Promise<EffectRow | null> {
  const rows = await db(ctx).$queryRaw<EffectRow[]>`
    SELECT e.id::text AS id, e.ban_id::text AS "banId", e.phase, e.kind, e.target_key AS "targetKey", e.state,
      e.detail, e.failure_code AS "failureCode", e.planned_at AS "plannedAt", e.settled_at AS "settledAt"
    FROM user_ban_effects e WHERE e.id = ${effectId}::uuid`;
  return rows[0] ?? null;
}

export async function partnerIdOf(ctx: DbContext, userId: string): Promise<string | null> {
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM delivery_partners WHERE user_id = ${userId}::uuid`;
  return rows[0]?.id ?? null;
}

export async function offerIsOpen(ctx: DbContext, offerId: string): Promise<boolean> {
  const rows = await db(ctx).$queryRaw<{ open: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM delivery_offers WHERE id = ${offerId}::uuid AND status = 'PENDING') AS open`;
  return rows[0]?.open ?? false;
}

export async function deliveryNow(
  ctx: DbContext,
  deliveryId: string,
): Promise<{ partnerId: string | null; status: string } | null> {
  const rows = await db(ctx).$queryRaw<{ partnerId: string | null; status: string }[]>`
    SELECT partner_id::text AS "partnerId", status::text AS status FROM deliveries WHERE id = ${deliveryId}::uuid`;
  return rows[0] ?? null;
}

export async function orderStatusOf(ctx: DbContext, orderId: string): Promise<string | null> {
  const rows = await db(ctx).$queryRaw<{ status: string }[]>`
    SELECT status::text AS status FROM orders WHERE id = ${orderId}::uuid`;
  return rows[0]?.status ?? null;
}

/** What F10's queue ping needs for cases a staff ban or role change released. */
export async function casePings(
  ctx: DbContext,
  caseIds: readonly string[],
): Promise<
  { caseId: string; kind: string; pool: string; urgent: boolean; orderId: string | null }[]
> {
  if (caseIds.length === 0) return [];
  return db(ctx).$queryRaw`
    SELECT id::text AS "caseId", kind::text AS kind, pool::text AS pool, urgent, order_id::text AS "orderId"
    FROM support_cases WHERE id = ANY(${[...caseIds]}::uuid[])`;
}

/** Which parts of the ban its latest change moved (one transaction writes both entries). */
export async function lastBanChange(
  ctx: DbContext,
  banId: string,
): Promise<{ endsChanged: boolean; reasonChanged: boolean }> {
  const rows = await db(ctx).$queryRaw<{ endsChanged: boolean; reasonChanged: boolean }[]>`
    WITH latest AS (
      SELECT kind FROM user_account_events
      WHERE ban_id = ${banId}::uuid AND kind IN ('ban-ends-changed', 'ban-reason-changed')
        AND at = (SELECT max(at) FROM user_account_events
          WHERE ban_id = ${banId}::uuid AND kind IN ('ban-ends-changed', 'ban-reason-changed')))
    SELECT EXISTS (SELECT 1 FROM latest WHERE kind = 'ban-ends-changed') AS "endsChanged",
      EXISTS (SELECT 1 FROM latest WHERE kind = 'ban-reason-changed') AS "reasonChanged"`;
  return rows[0] ?? { endsChanged: false, reasonChanged: false };
}

export interface BanOrderRow {
  orderId: string;
  choice: 'cancel' | 'finish' | 'unpaid';
  number: string;
  status: string;
  paymentMethod: 'CASH' | 'CARD';
  paymentStatus: string;
  cardBrand: string | null;
  cardLast4: string | null;
  totalCents: number;
  refundedCents: number;
  cancelReason: string | null;
}

export async function banOrders(ctx: DbContext, banId: string): Promise<BanOrderRow[]> {
  return db(ctx).$queryRaw<BanOrderRow[]>`
    SELECT bo.order_id::text AS "orderId", bo.choice, o.number, o.status::text AS status,
      o.payment_method::text AS "paymentMethod", o.payment_status::text AS "paymentStatus", o.card_brand AS "cardBrand",
      o.card_last4 AS "cardLast4", o.total_cents AS "totalCents", o.refunded_cents AS "refundedCents",
      o.cancel_reason AS "cancelReason"
    FROM user_ban_orders bo JOIN orders o ON o.id = bo.order_id
    WHERE bo.ban_id = ${banId}::uuid ORDER BY o.created_at, o.id`;
}

/**
 * Open orders the ban didn't list, for the late-order check (X2.4). Every order open when the
 * ban committed is listed, so anything else raced it; no clock comparison, which the app
 * server's and the database's clocks could disagree on.
 */
export async function unlistedOpenOrders(
  ctx: DbContext,
  userId: string,
  banId: string,
): Promise<OpenOrderRow[]> {
  return db(ctx).$queryRaw<OpenOrderRow[]>`
    SELECT o.id::text AS "orderId", o.number, o.status::text AS status, o.payment_method::text AS "paymentMethod",
      o.payment_status::text AS "paymentStatus", o.total_cents AS "totalCents", o.refunded_cents AS "refundedCents",
      o.card_brand AS "cardBrand", o.card_last4 AS "cardLast4", o.number LIKE 'S%' AS "isSample",
      NULL::text AS "deliveryStatus", NULL::text AS "courierName", o.created_at AS "createdAt"
    FROM orders o
    WHERE o.user_id = ${userId}::uuid AND o.status::text IN ${OPEN_STATUSES}
      AND NOT EXISTS (SELECT 1 FROM user_ban_orders bo WHERE bo.ban_id = ${banId}::uuid AND bo.order_id = o.id)
    ORDER BY o.created_at, o.id`;
}

export async function addLateOrder(ctx: DbContext, banId: string, order: OpenOrderRow) {
  await db(ctx).$executeRaw`SELECT app_add_ban_order(${banId}::uuid, ${order.orderId}::uuid)`;
}

/** Orders the ban didn't list: recorded with "Cancel it", each with its own effect when asked. */
export async function addLateOrders(
  ctx: DbContext,
  banId: string,
  orders: readonly { order: OpenOrderRow; effect: string | null }[],
) {
  for (const { order, effect } of orders) {
    await addLateOrder(ctx, banId, order);
    if (effect) await planEffect(ctx, banId, 'start', effect, order.orderId, { late: true });
  }
}

export interface MailFacts {
  userId: string;
  email: string;
  name: string;
  role: string;
  isDemo: boolean;
  deleted: boolean;
  banned: boolean;
}

export async function findMailFacts(ctx: DbContext, userId: string): Promise<MailFacts | null> {
  const rows = await db(ctx).$queryRaw<MailFacts[]>`
    SELECT u.id::text AS "userId", u.email, u.name, u.role, u.is_demo AS "isDemo", u.deleted_at IS NOT NULL AS deleted,
      coalesce(u.banned, false) AS banned
    FROM users u WHERE u.id = ${userId}::uuid`;
  return rows[0] ?? null;
}

export async function banScreen(ctx: DbContext, userId: string) {
  const rows = await db(ctx).$queryRaw<
    {
      r: {
        banId: string;
        since: string;
        until: string | null;
        reason: string | null;
        role: string;
      } | null;
    }[]
  >`
    SELECT app_ban_screen(${userId}::uuid) AS r`;
  return rows[0]?.r ?? null;
}

export async function findUserIdByEmail(ctx: DbContext, email: string): Promise<string | null> {
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM users WHERE email = ${email} AND deleted_at IS NULL`;
  return rows[0]?.id ?? null;
}

export async function hasActiveBan(ctx: DbContext, userId: string): Promise<boolean> {
  const rows = await db(ctx).$queryRaw<{ banned: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM user_bans WHERE user_id = ${userId}::uuid AND state = 'ACTIVE') AS banned`;
  return rows[0]?.banned ?? false;
}

/** Whether a session token still has a live row (a ban or a sign-out everywhere deletes them). */
export async function sessionIsLive(ctx: DbContext, token: string): Promise<boolean> {
  const rows = await db(ctx).$queryRaw<{ live: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM sessions WHERE token = ${token} AND expires_at > app_now()) AS live`;
  return rows[0]?.live ?? false;
}

export async function hasPendingBan(ctx: DbContext, userId: string): Promise<boolean> {
  const rows = await db(ctx).$queryRaw<{ pending: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM user_bans WHERE user_id = ${userId}::uuid AND state = 'PENDING') AS pending`;
  return rows[0]?.pending ?? false;
}

/** Accounts that share a phone or a card fingerprint with this one, whose flags just changed. */
export async function sharingAccounts(
  ctx: DbContext,
  userId: string,
): Promise<{ id: string; staff: boolean }[]> {
  return db(ctx).$queryRaw<{ id: string; staff: boolean }[]>`
    SELECT account_id::text AS id, staff FROM app_accounts_sharing(${userId}::uuid)`;
}

export async function recordCardFingerprint(
  ctx: DbContext,
  userId: string,
  hash: string,
  source: 'payment' | 'saved-card',
) {
  await db(ctx)
    .$executeRaw`SELECT app_record_card_fingerprint(${userId}::uuid, ${hash}, ${source})`;
}

export async function setAuthorRatings(ctx: DbContext, userId: string, hide: boolean) {
  const rows = await db(ctx).$queryRaw<
    { r: { count: number; dishIds: string[]; partnerIds: string[] } }[]
  >`
    SELECT app_set_author_ratings(${userId}::uuid, ${hide}) AS r`;
  return rows[0]?.r ?? { count: 0, dishIds: [], partnerIds: [] };
}

/** A ban that should have ended, or a waiting one that should have started (the sweep). */
export async function dueBans(ctx: DbContext): Promise<{ expire: BanRow[]; start: BanRow[] }> {
  const expire = await db(ctx).$queryRaw<BanRow[]>`
    SELECT ${BAN_COLUMNS} FROM user_bans b
    WHERE b.state = 'ACTIVE' AND b.ends_at IS NOT NULL AND b.ends_at <= app_now() ORDER BY b.ends_at LIMIT 200`;
  const start = await db(ctx).$queryRaw<BanRow[]>`
    SELECT ${BAN_COLUMNS} FROM user_bans b LEFT JOIN deliveries d ON d.id = b.starts_after_delivery_id
    WHERE b.state = 'PENDING' AND (b.pending_cap_at <= app_now() OR d.status IS DISTINCT FROM 'PICKED_UP')
    ORDER BY b.created_at LIMIT 200`;
  return { expire, start };
}

/** Start effects still pending long after they were planned (the sweep re-sends them). */
export async function stuckBans(ctx: DbContext): Promise<string[]> {
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT DISTINCT e.ban_id::text AS id FROM user_ban_effects e JOIN user_bans b ON b.id = e.ban_id
    WHERE e.state = 'pending' AND e.planned_at < app_now() - interval '10 minutes' AND b.state <> 'PENDING'
    LIMIT 100`;
  return rows.map((r) => r.id);
}

/** The auth library's flag and the record disagree (an alert, never a fix). */
export async function mirrorMismatches(ctx: DbContext): Promise<number> {
  const rows = await db(ctx).$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM users u
    WHERE coalesce(u.banned, false) <> EXISTS (SELECT 1 FROM user_bans b WHERE b.user_id = u.id AND b.state = 'ACTIVE')`;
  return rows[0]?.n ?? 0;
}

/** U22: written at most every 5 minutes; demo accounts never. */
export async function touchLastSeen(ctx: DbContext, userId: string) {
  await db(ctx).$executeRaw`
    UPDATE users SET last_seen_at = app_now()
    WHERE id = ${userId}::uuid AND NOT is_demo
      AND (last_seen_at IS NULL OR last_seen_at < app_now() - interval '5 minutes')`;
}

// ------------------------------------------------------------------ the list, the page, the history (A86, A87)

const STAFF_ROLES = Prisma.sql`('kitchen', 'support', 'content_editor', 'admin')`;

export function searchIds(ctx: DbContext, kinds: SearchKinds) {
  return db(ctx).$queryRaw<{ user_id: string; how: string }[]>`
    SELECT user_id::text AS user_id, how FROM app_user_search(${JSON.stringify(kinds)}::jsonb) AS s(user_id, how)`;
}

export async function flaggedIds(ctx: DbContext, flag: UserFlag): Promise<string[] | null> {
  switch (flag) {
    case 'shared-phone':
    case 'shared-card': {
      const rows = await db(ctx).$queryRaw<
        { id: string }[]
      >`SELECT x::text AS id FROM app_flagged_user_ids(${flag}) x`;
      return rows.map((r) => r.id);
    }
    case 'frequent-requests': {
      const rows = await db(ctx).$queryRaw<{ id: string }[]>`
        SELECT customer_id::text AS id FROM support_cases
        WHERE kind = 'REFUND' AND customer_id IS NOT NULL AND sent_at > app_now() - interval '30 days'
        GROUP BY customer_id HAVING count(*) >= 3`;
      return rows.map((r) => r.id);
    }
    case 'upheld-reports': {
      const rows = await db(ctx).$queryRaw<{ id: string }[]>`
        SELECT p.user_id::text AS id FROM support_decisions dd
        JOIN support_cases s ON s.id = dd.case_id JOIN delivery_partners p ON p.id = s.partner_id
        WHERE dd.kind = 'courier-report' AND dd.outcome = 'upheld' AND dd.decided_at > app_now() - interval '30 days'
        GROUP BY p.user_id HAVING count(*) >= 3`;
      return rows.map((r) => r.id);
    }
    case 'plate-used':
    case 'id-used': {
      const column = flag === 'plate-used' ? Prisma.sql`f.same_plate` : Prisma.sql`f.same_id`;
      const rows = await db(ctx).$queryRaw<{ id: string }[]>`
        SELECT p.user_id::text AS id FROM delivery_partners p
        WHERE EXISTS (SELECT 1 FROM app_partner_flag_matches(p.id) f WHERE ${column})`;
      return rows.map((r) => r.id);
    }
    default:
      return null;
  }
}

export interface ListFilter {
  query: UsersQuery;
  staffTab: boolean;
  ids: string[] | null;
  noTwoFactor: boolean;
}

function where(filter: ListFilter): Prisma.Sql {
  const { query } = filter;
  const parts: Prisma.Sql[] = [Prisma.sql`true`];
  switch (query.tab) {
    case 'customers':
      parts.push(Prisma.sql`d.role = 'customer'`);
      break;
    case 'partners':
      parts.push(Prisma.sql`(d.role = 'partner' OR d.partner_status = 'APPLIED')`);
      break;
    case 'staff':
      if (filter.staffTab) parts.push(Prisma.sql`d.role IN ${STAFF_ROLES}`);
      break;
    case 'banned':
      parts.push(Prisma.sql`d.ban_id IS NOT NULL`);
      break;
    default:
      break;
  }
  if (query.role.length > 0) {
    const roles: Prisma.Sql[] = [];
    for (const role of query.role) {
      if (role === 'applicant')
        roles.push(Prisma.sql`(d.role = 'customer' AND d.partner_status = 'APPLIED')`);
      else if (role === 'customer')
        roles.push(
          Prisma.sql`(d.role = 'customer' AND d.partner_status IS DISTINCT FROM 'APPLIED')`,
        );
      else roles.push(Prisma.sql`d.role = ${role}`);
    }
    parts.push(Prisma.sql`(${Prisma.join(roles, ' OR ')})`);
  }
  switch (query.status) {
    case 'active':
      parts.push(Prisma.sql`d.ban_id IS NULL AND d.email_verified`);
      break;
    case 'banned':
      parts.push(Prisma.sql`d.ban_state = 'ACTIVE'`);
      break;
    case 'ban-ends-7d':
      parts.push(
        Prisma.sql`d.ban_state = 'ACTIVE' AND d.ban_ends_at <= app_now() + interval '7 days'`,
      );
      break;
    case 'ban-pending':
      parts.push(Prisma.sql`d.ban_state = 'PENDING'`);
      break;
    case 'unconfirmed':
      parts.push(Prisma.sql`d.ban_id IS NULL AND NOT d.email_verified`);
      break;
    default:
      break;
  }
  if (query.joinedFrom) parts.push(Prisma.sql`d.created_at >= ${query.joinedFrom}::date`);
  if (query.joinedTo) parts.push(Prisma.sql`d.created_at < ${query.joinedTo}::date + 1`);
  if (query.seen === 'active-7d')
    parts.push(Prisma.sql`d.last_seen_at > app_now() - interval '7 days'`);
  if (query.seen === 'idle-90d') {
    parts.push(
      Prisma.sql`(d.last_seen_at IS NULL OR d.last_seen_at < app_now() - interval '90 days')`,
    );
  }
  if (filter.noTwoFactor)
    parts.push(Prisma.sql`d.role IN ${STAFF_ROLES} AND NOT d.two_factor_enabled`);
  if (filter.ids) {
    if (filter.ids.length === 0) parts.push(Prisma.sql`false`);
    else
      parts.push(
        Prisma.sql`d.id IN (${Prisma.join(filter.ids.map((id) => Prisma.sql`${id}::uuid`))})`,
      );
  }
  return Prisma.join(parts, ' AND ');
}

function orderBy(query: UsersQuery): Prisma.Sql {
  const dir = query.dir === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  switch (query.sort) {
    case 'seen':
      return Prisma.sql`d.last_seen_at ${dir} NULLS LAST, d.id`;
    case 'orders':
      return Prisma.sql`(d.delivered_orders + coalesce(d.deliveries, 0)) ${dir}, d.id`;
    case 'name':
      return query.dir === 'desc'
        ? Prisma.sql`lower(d.name) DESC, d.id`
        : Prisma.sql`lower(d.name) ASC, d.id`;
    default:
      return Prisma.sql`d.created_at ${dir}, d.id`;
  }
}

export async function listPage(ctx: DbContext, filter: ListFilter, offset: number, limit: number) {
  const condition = where(filter);
  const rows = await db(ctx).$queryRaw<AccountRow[]>`
    SELECT ${ACCOUNT_COLUMNS} FROM user_account_directory d WHERE ${condition}
    ORDER BY ${orderBy(filter.query)} LIMIT ${limit} OFFSET ${offset}`;
  const total = await db(ctx).$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM user_account_directory d WHERE ${condition}`;
  return { rows, total: total[0]?.n ?? 0 };
}

export async function tabCounts(ctx: DbContext) {
  const rows = await db(ctx).$queryRaw<
    { all: number; customers: number; partners: number; staff: number; banned: number }[]
  >`
    SELECT count(*)::int AS all,
      count(*) FILTER (WHERE d.role = 'customer')::int AS customers,
      count(*) FILTER (WHERE d.role = 'partner' OR d.partner_status = 'APPLIED')::int AS partners,
      count(*) FILTER (WHERE d.role IN ${STAFF_ROLES})::int AS staff,
      count(*) FILTER (WHERE d.ban_id IS NOT NULL)::int AS banned
    FROM user_account_directory d`;
  return rows[0] ?? { all: 0, customers: 0, partners: 0, staff: 0, banned: 0 };
}

export function activeAdminIds(ctx: DbContext) {
  return db(ctx).$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM users WHERE role = 'admin' AND app_is_active_admin(id)`;
}

export interface FlagHit {
  userId: string;
  kind: string;
  /** Null when the caller may not see that account (the demo admin and a real person). */
  otherId: string | null;
  otherName: string;
  otherBannedAt: Date | null;
  otherIsStaff: boolean;
}

export function sharedFlags(ctx: DbContext, ids: string[]) {
  if (ids.length === 0) return Promise.resolve([] as FlagHit[]);
  return db(ctx).$queryRaw<FlagHit[]>`
    SELECT user_id::text AS "userId", kind, other_id::text AS "otherId", other_name AS "otherName",
      other_banned_at AS "otherBannedAt", other_is_staff AS "otherIsStaff"
    FROM app_user_flags(${ids}::uuid[])`;
}

export function otherFlags(ctx: DbContext, ids: string[]) {
  if (ids.length === 0) return Promise.resolve([] as { userId: string; kind: UserFlag }[]);
  return db(ctx).$queryRaw<{ userId: string; kind: UserFlag }[]>`
    SELECT x.user_id::text AS "userId", 'frequent-requests' AS kind
    FROM app_customer_support_flags(${ids}::uuid[]) x WHERE x.requests_30d >= 3
    UNION ALL
    SELECT p.user_id::text, 'upheld-reports'
    FROM app_courier_flags((SELECT coalesce(array_agg(id), '{}') FROM delivery_partners WHERE user_id = ANY (${ids}::uuid[]))) c
    JOIN delivery_partners p ON p.id = c.partner_id WHERE c.upheld_30d >= 3
    UNION ALL
    SELECT p.user_id::text, 'plate-used' FROM delivery_partners p
    WHERE p.user_id = ANY (${ids}::uuid[]) AND EXISTS (SELECT 1 FROM app_partner_flag_matches(p.id) f WHERE f.same_plate)
    UNION ALL
    SELECT p.user_id::text, 'id-used' FROM delivery_partners p
    WHERE p.user_id = ANY (${ids}::uuid[]) AND EXISTS (SELECT 1 FROM app_partner_flag_matches(p.id) f WHERE f.same_id)`;
}

// ------------------------------------------------------------------ the account page

export interface BanDirectoryRow {
  id: string;
  state: 'PENDING' | 'ACTIVE' | 'ENDED';
  bannedBy: string | null;
  bannedByName: string | null;
  bannedByRole: string;
  reason: string | null;
  staffNote: string | null;
  sourceCaseId: string | null;
  sourceCaseNumber: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  pendingCapAt: Date | null;
  backfilled: boolean;
  createdAt: Date;
  masked: boolean;
}

export async function banPanelRow(ctx: DbContext, banId: string): Promise<BanDirectoryRow | null> {
  const rows = await db(ctx).$queryRaw<BanDirectoryRow[]>`
    SELECT b.id::text AS id, b.state, b.banned_by::text AS "bannedBy", b.banned_by_name AS "bannedByName",
      b.banned_by_role AS "bannedByRole", b.reason, b.staff_note AS "staffNote", b.source_case_id::text AS "sourceCaseId",
      s.number::int AS "sourceCaseNumber", b.starts_at AS "startsAt", b.ends_at AS "endsAt",
      b.pending_cap_at AS "pendingCapAt", b.backfilled, b.created_at AS "createdAt", b.masked
    FROM user_ban_directory b LEFT JOIN support_cases s ON s.id = b.source_case_id
    WHERE b.id = ${banId}::uuid`;
  return rows[0] ?? null;
}

export interface EffectDirectoryRow {
  id: string;
  kind: string;
  targetKey: string;
  state: 'pending' | 'done' | 'failed' | 'skipped';
  detail: Record<string, unknown>;
  settledAt: Date | null;
  plannedAt: Date;
  orderNumber: string | null;
  orderPaymentStatus: string | null;
  orderRefundedCents: number | null;
  courierName: string | null;
  nextCourierName: string | null;
  caseNumbers: number[] | null;
}

export async function banEffects(ctx: DbContext, banId: string): Promise<EffectDirectoryRow[]> {
  return db(ctx).$queryRaw<EffectDirectoryRow[]>`
    SELECT e.id::text AS id, e.kind, e.target_key AS "targetKey", e.state, e.detail, e.settled_at AS "settledAt",
      e.planned_at AS "plannedAt",
      coalesce(o.number, od.number) AS "orderNumber", o.payment_status::text AS "orderPaymentStatus",
      o.refunded_cents AS "orderRefundedCents",
      cu.name AS "courierName",
      nu.name AS "nextCourierName",
      (SELECT array_agg(s.number::int ORDER BY s.number) FROM support_cases s
        WHERE e.kind = 'cases-released' AND s.id::text IN (SELECT jsonb_array_elements_text(e.detail -> 'caseIds'))) AS "caseNumbers"
    FROM user_ban_effect_directory e
    LEFT JOIN orders o ON e.kind LIKE 'order-%' AND o.id::text = e.target_key
    LEFT JOIN deliveries dd ON e.kind IN ('delivery-released', 'carried-now') AND dd.id::text = e.target_key
    LEFT JOIN delivery_offers f ON e.kind = 'offer-withdrawn' AND f.id::text = e.target_key
    LEFT JOIN deliveries fd ON fd.id = f.delivery_id
    LEFT JOIN orders od ON od.id = coalesce(dd.order_id, fd.order_id)
    LEFT JOIN deliveries ld ON ld.order_id = o.id
    LEFT JOIN delivery_partners lp ON lp.id = coalesce(ld.partner_id, ld.ended_partner_id)
    LEFT JOIN users cu ON cu.id = lp.user_id
    LEFT JOIN delivery_partners np ON np.id = fd.partner_id AND fd.partner_id IS DISTINCT FROM f.partner_id
    LEFT JOIN users nu ON nu.id = np.user_id
    WHERE e.ban_id = ${banId}::uuid AND e.phase = 'start'
    ORDER BY e.planned_at, e.id`;
}

export async function signInAttempts(ctx: DbContext, userId: string, since: Date) {
  const rows = await db(ctx).$queryRaw<{ count: number; lastAt: Date | null }[]>`
    SELECT count(*)::int AS count, max(created_at) AS "lastAt" FROM audit_logs
    WHERE action = 'auth.sign-in-failed' AND target_id = ${userId} AND data ->> 'reason' = 'suspended'
      AND created_at >= ${since}`;
  return rows[0] ?? { count: 0, lastAt: null };
}

export async function attemptDays(ctx: DbContext, userId: string, timeZone: string) {
  return db(ctx).$queryRaw<{ day: string; count: number; lastAt: Date }[]>`
    SELECT to_char(timezone(${timeZone}, timezone('UTC', created_at)), 'YYYY-MM-DD') AS day, count(*)::int AS count,
      max(created_at) AS "lastAt"
    FROM audit_logs
    WHERE action = 'auth.sign-in-failed' AND target_id = ${userId} AND data ->> 'reason' = 'suspended'
    GROUP BY 1 ORDER BY 1 DESC LIMIT 400`;
}

export interface HistoryRow {
  id: string;
  kind: string;
  actorKind: string;
  actorName: string | null;
  actorRole: string;
  oldEndsAt: Date | null;
  newEndsAt: Date | null;
  oldText: string | null;
  newText: string | null;
  note: string | null;
  data: Record<string, unknown>;
  at: Date;
  masked: boolean;
  orderNumber: string | null;
  caseNumber: number | null;
}

export async function historyRows(ctx: DbContext, userId: string): Promise<HistoryRow[]> {
  return db(ctx).$queryRaw<HistoryRow[]>`
    SELECT e.id::text AS id, e.kind, e.actor_kind AS "actorKind", e.actor_name AS "actorName", e.actor_role AS "actorRole",
      e.old_ends_at AS "oldEndsAt", e.new_ends_at AS "newEndsAt", e.old_text AS "oldText", e.new_text AS "newText",
      e.note, e.data, e.at, e.masked,
      o.number AS "orderNumber", s.number::int AS "caseNumber"
    FROM user_account_event_directory e
    LEFT JOIN user_bans b ON b.id = e.ban_id
    LEFT JOIN deliveries d ON d.id = b.starts_after_delivery_id
    LEFT JOIN orders o ON o.id = d.order_id
    LEFT JOIN support_cases s ON s.id = b.source_case_id
    WHERE e.user_id = ${userId}::uuid
    ORDER BY e.at DESC, e.id DESC
    LIMIT 1000`;
}

export interface OrderLine {
  orderId: string;
  number: string;
  status: string;
  paymentMethod: string;
  totalCents: number;
  at: Date;
}

export async function customerOrders(ctx: DbContext, userId: string) {
  const last = await db(ctx).$queryRaw<OrderLine[]>`
    SELECT id::text AS "orderId", number, status::text AS status, payment_method::text AS "paymentMethod",
      total_cents AS "totalCents", coalesce(placed_at, created_at) AS at
    FROM orders WHERE user_id = ${userId}::uuid AND status::text NOT IN ('PENDING_PAYMENT', 'FAILED')
    ORDER BY created_at DESC LIMIT 10`;
  const paid = await db(ctx).$queryRaw<{ cents: number | null }[]>`
    SELECT sum(total_cents - refunded_cents)::int AS cents FROM orders
    WHERE user_id = ${userId}::uuid AND status = 'DELIVERED' AND delivered_at > app_now() - interval '90 days'`;
  const requests = await db(ctx).$queryRaw<{ d30: number; d90: number }[]>`
    SELECT count(*) FILTER (WHERE sent_at > app_now() - interval '30 days')::int AS d30,
      count(*) FILTER (WHERE sent_at > app_now() - interval '90 days')::int AS d90
    FROM support_cases WHERE customer_id = ${userId}::uuid AND kind = 'REFUND'`;
  return { last, paid90dCents: paid[0]?.cents ?? 0, requests: requests[0] ?? { d30: 0, d90: 0 } };
}

/** A87.3 (review S8): the courier's rating and F10's reports about and from them. */
export async function partnerReports(ctx: DbContext, partnerId: string, since30: Date) {
  const partner = await db(ctx).deliveryPartner.findUnique({
    where: { id: partnerId },
    select: { ratingAvg: true, ratingCount: true },
  });
  const upheld30d = await db(ctx).supportDecision.count({
    where: {
      kind: 'courier-report',
      outcome: 'upheld',
      decidedAt: { gte: since30 },
      supportCase: { partnerId },
    },
  });
  const lastAbout = await db(ctx).supportCase.findMany({
    where: { partnerId, kind: 'ABOUT_COURIER' },
    orderBy: { sentAt: 'desc' },
    take: 3,
    select: {
      id: true,
      number: true,
      sentAt: true,
      reasons: true,
      status: true,
      decision: { select: { outcome: true, reportAction: true } },
    },
  });
  const from = await db(ctx).supportCase.count({ where: { partnerId, kind: 'FROM_COURIER' } });
  return { partner, upheld30d, lastAbout, from };
}

export async function partnerNow(ctx: DbContext, partnerId: string) {
  const rows = await db(ctx).$queryRaw<
    {
      online: boolean;
      lastSeenAt: Date | null;
      offlineReason: string | null;
      offlineAt: Date | null;
    }[]
  >`
    SELECT is_online AS online, last_seen_at AS "lastSeenAt", offline_reason AS "offlineReason", offline_at AS "offlineAt"
    FROM delivery_partners WHERE id = ${partnerId}::uuid`;
  return rows[0] ?? null;
}

/** The accounts carrying every one of these flags, one query at a time; null when none filters. */
export async function flaggedIdsAll(
  ctx: DbContext,
  flags: readonly UserFlag[],
): Promise<string[] | null> {
  let ids: string[] | null = null;
  for (const flag of flags) {
    const flagged = await flaggedIds(ctx, flag);
    if (flagged) ids = ids ? ids.filter((id) => flagged.includes(id)) : flagged;
  }
  return ids;
}

/** An account's role, for the platform (a direct ban of a staff account by SUPPORT, A94.2). */
export async function findRole(ctx: DbContext, userId: string): Promise<string | null> {
  const rows = await db(ctx).$queryRaw<{ role: string }[]>`
    SELECT role FROM users WHERE id = ${userId}::uuid AND deleted_at IS NULL`;
  return rows[0]?.role ?? null;
}
