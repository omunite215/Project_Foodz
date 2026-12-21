import 'server-only';
import { Prisma } from '@/server/db/generated/client';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';

/*
 * Coupon data access (F12 §9–§11). Writes go through the database functions; reads run as the
 * caller, store credit through its own view (never its code).
 */

export type Outcome = { outcome: string } & Record<string, unknown>;

const first = (rows: { r: Outcome | null }[]): Outcome => rows[0]?.r ?? { outcome: 'not-found' };

/**
 * An outcome with the database's clock beside it (`dbNow`), read in the same statement. `now()`
 * holds for the whole transaction, so it is the instant the function counted an Undo's
 * `undoUntil` from; the screens count the time left from that pair alone (design 3.1).
 */
const withDbNow = (rows: { r: Outcome | null; at: string | null }[]): Outcome => {
  const outcome = first(rows);
  const at = rows[0]?.at;
  return at ? { ...outcome, dbNow: at } : outcome;
};

/** The database's clock in the functions' ISO format (`app_iso`'s). */
const DB_NOW = Prisma.sql`to_char(app_now(), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * The database's clock, constant for the rest of this transaction. A code's start and end are
 * read against it, never against this server's clock (which drifts).
 */
export async function databaseNow(ctx: DbContext): Promise<Date> {
  const rows = await db(ctx).$queryRaw<{ now: Date }[]>`SELECT app_now() AS "now"`;
  return rows[0]?.now ?? new Date();
}

export async function saveCoupon(
  ctx: DbContext,
  payload: Record<string, unknown>,
): Promise<Outcome> {
  return first(
    await db(ctx).$queryRaw`SELECT app_save_coupon(${JSON.stringify(payload)}::jsonb) AS r`,
  );
}

export async function switchCoupon(
  ctx: DbContext,
  couponId: string,
  on: boolean,
  expected: number,
  key: string,
  stepUp: string,
  undoSeconds: number,
): Promise<Outcome> {
  return withDbNow(
    await db(ctx)
      .$queryRaw`SELECT app_switch_coupon(${couponId}::uuid, ${on}, ${expected}::integer, ${key}::uuid, ${stepUp}, ${undoSeconds}::integer) AS r, ${DB_NOW} AS at`,
  );
}

export async function undoSwitch(ctx: DbContext, eventId: string): Promise<Outcome> {
  return first(await db(ctx).$queryRaw`SELECT app_undo_coupon_switch(${eventId}::uuid) AS r`);
}

export async function deleteCoupon(
  ctx: DbContext,
  couponId: string,
  expected: number,
): Promise<Outcome> {
  return first(
    await db(ctx).$queryRaw`SELECT app_delete_coupon(${couponId}::uuid, ${expected}::integer) AS r`,
  );
}

// ------------------------------------------------------------------ one coupon

const couponFields = {
  id: true,
  code: true,
  description: true,
  type: true,
  value: true,
  maxDiscountCents: true,
  minSubtotalCents: true,
  cuisines: true,
  usageLimit: true,
  perUserLimit: true,
  usedCount: true,
  ownerUserId: true,
  isStoreCredit: true,
  isActive: true,
  startsAt: true,
  endsAt: true,
  createdAt: true,
  firstOrderOnly: true,
  version: true,
  createdBy: true,
  updatedBy: true,
  disabledAt: true,
  disabledBy: true,
} as const;

export type CouponRecord = Prisma.CouponGetPayload<{ select: typeof couponFields }>;

export function findCoupon(ctx: DbContext, id: string) {
  return db(ctx).coupon.findUnique({ where: { id }, select: couponFields });
}

export function findCoupons(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return db(ctx).coupon.findMany({ where: { id: { in: [...ids] } }, select: couponFields });
}

export function findByCode(ctx: DbContext, code: string) {
  return db(ctx).coupon.findUnique({ where: { code }, select: { id: true } });
}

/** Held and used uses per coupon, and whether any redemption row exists at all. */
export async function useCounts(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { held: number; used: number; rows: number }>();
  const rows = await db(ctx).$queryRaw<
    { coupon_id: string; held: number; used: number; rows: number }[]
  >`
    SELECT coupon_id::text AS coupon_id,
      count(*) FILTER (WHERE status = 'RESERVED')::int AS held,
      count(*) FILTER (WHERE status = 'REDEEMED')::int AS used,
      count(*)::int AS rows
    FROM coupon_redemptions WHERE coupon_id = ANY (${[...ids]}::uuid[]) GROUP BY coupon_id`;
  return new Map(rows.map((r) => [r.coupon_id, { held: r.held, used: r.used, rows: r.rows }]));
}

/** The coupons any campaign or campaign version names (they can't be deleted). */
export async function namedCoupons(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT DISTINCT coupon_id::text AS id FROM campaigns WHERE coupon_id = ANY (${[...ids]}::uuid[])
    UNION
    SELECT DISTINCT coupon_id::text FROM campaign_versions WHERE coupon_id = ANY (${[...ids]}::uuid[])`;
  return new Set(rows.map((r) => r.id));
}

/** Live, scheduled and paused campaigns carrying each code. */
export function campaignsShowing(ctx: DbContext, couponIds: readonly string[], now: Date) {
  if (couponIds.length === 0) return Promise.resolve([]);
  return db(ctx).campaign.findMany({
    where: {
      couponId: { in: [...couponIds] },
      publishedAt: { not: null },
      endedEarlyAt: null,
      endsAt: { gt: now },
    },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      subtitle: true,
      placement: true,
      couponId: true,
      version: true,
      publishedAt: true,
      startsAt: true,
      endsAt: true,
      pausedAt: true,
      endedEarlyAt: true,
      menuItems: { select: { isAvailable: true } },
    },
  });
}

// ------------------------------------------------------------------ the list (§10.1)

export interface CouponListFilter {
  tab: 'on' | 'scheduled' | 'off' | 'ended';
  q: string;
  codePart: string;
  types: ('PERCENT' | 'FIXED' | 'FREE_DELIVERY')[];
  cuisines: string[];
  every: boolean;
  first: boolean;
  campaign: boolean;
  sort: 'created' | 'uses' | 'end';
  offset: number;
  limit: number;
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

function listWhere(filter: CouponListFilter) {
  const parts: Prisma.Sql[] = [Prisma.sql`NOT c.is_store_credit AND c.owner_user_id IS NULL`];
  const tabStatus =
    filter.tab === 'ended' ? Prisma.sql`IN ('ended', 'used-up')` : Prisma.sql`= ${filter.tab}`;
  parts.push(Prisma.sql`app_coupon_status(c, app_now()) ${tabStatus}`);
  if (filter.q) {
    const like = `%${escapeLike(filter.q)}%`;
    parts.push(
      filter.codePart
        ? Prisma.sql`(c.code LIKE ${`%${escapeLike(filter.codePart)}%`} OR c.description ILIKE ${like})`
        : Prisma.sql`c.description ILIKE ${like}`,
    );
  }
  if (filter.types.length > 0) parts.push(Prisma.sql`c.type::text = ANY (${filter.types}::text[])`);
  if (filter.every || filter.cuisines.length > 0) {
    const ors: Prisma.Sql[] = [];
    if (filter.every) ors.push(Prisma.sql`coalesce(cardinality(c.cuisines), 0) = 0`);
    if (filter.cuisines.length > 0)
      ors.push(Prisma.sql`c.cuisines::text[] && ${filter.cuisines}::text[]`);
    parts.push(Prisma.sql`(${Prisma.join(ors, ' OR ')})`);
  }
  if (filter.first) parts.push(Prisma.sql`c.first_order_only`);
  if (filter.campaign) {
    parts.push(Prisma.sql`EXISTS (SELECT 1 FROM campaigns k WHERE k.coupon_id = c.id AND k.published_at IS NOT NULL
      AND k.ended_early_at IS NULL AND k.ends_at > app_now())`);
  }
  return Prisma.join(parts, ' AND ');
}

export async function findListPage(ctx: DbContext, filter: CouponListFilter) {
  const where = listWhere(filter);
  const order =
    filter.sort === 'uses'
      ? Prisma.sql`c.used_count DESC, c.created_at DESC`
      : filter.sort === 'end'
        ? Prisma.sql`c.ends_at ASC NULLS LAST, c.created_at DESC`
        : Prisma.sql`c.created_at DESC`;
  const total = await db(ctx).$queryRaw<
    { n: number }[]
  >`SELECT count(*)::int AS n FROM coupons c WHERE ${where}`;
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT c.id::text AS id FROM coupons c WHERE ${where}
    ORDER BY ${order}, c.id ASC OFFSET ${filter.offset} LIMIT ${filter.limit}`;
  return { ids: rows.map((r) => r.id), total: total[0]?.n ?? 0 };
}

export async function countByStatus(ctx: DbContext) {
  const rows = await db(ctx).$queryRaw<{ status: string; n: number }[]>`
    SELECT app_coupon_status(c, app_now()) AS status, count(*)::int AS n FROM coupons c
    WHERE NOT c.is_store_credit AND c.owner_user_id IS NULL GROUP BY 1`;
  return new Map(rows.map((r) => [r.status, r.n]));
}

/** Public codes that are on or scheduled, for the campaign builder (A118.1). */
export function pickable(ctx: DbContext, now: Date) {
  return db(ctx).coupon.findMany({
    where: {
      isStoreCredit: false,
      ownerUserId: null,
      isActive: true,
      OR: [{ endsAt: null }, { endsAt: { gt: now } }],
    },
    orderBy: [{ code: 'asc' }],
    take: 200,
    select: couponFields,
  });
}

// ------------------------------------------------------------------ names and history

export async function staffNames(ctx: DbContext, ids: readonly (string | null)[]) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map<string, string>();
  const rows = await db(ctx).$queryRaw<{ id: string; name: string }[]>`
    SELECT id::text AS id, name FROM app_staff_names(${unique}::uuid[])`;
  return new Map(rows.map((r) => [r.id, r.name]));
}

const eventFields = {
  id: true,
  couponId: true,
  kind: true,
  changes: true,
  stepUp: true,
  actorKind: true,
  actorId: true,
  actorName: true,
  actorRole: true,
  version: true,
  undoUntil: true,
  undoOf: true,
  at: true,
} as const;

export type CouponEventRow = Prisma.CouponEventGetPayload<{ select: typeof eventFields }>;

export function eventsPage(ctx: DbContext, couponId: string, before: Date | null, take: number) {
  return db(ctx).couponEvent.findMany({
    where: { couponId, ...(before && { at: { lt: before } }) },
    // Insertion order: ids are random, and the database clock can step back.
    orderBy: { seq: 'desc' },
    take,
    select: eventFields,
  });
}

export function latestEvents(ctx: DbContext, couponIds: readonly string[]) {
  if (couponIds.length === 0) return Promise.resolve([]);
  return db(ctx).couponEvent.findMany({
    where: { couponId: { in: [...couponIds] } },
    orderBy: [{ couponId: 'asc' }, { at: 'desc' }],
    distinct: ['couponId'],
    select: eventFields,
  });
}

export function openUndos(
  ctx: DbContext,
  couponIds: readonly string[],
  viewerId: string,
  now: Date,
) {
  if (couponIds.length === 0) return Promise.resolve([]);
  return db(ctx).couponEvent.findMany({
    where: {
      couponId: { in: [...couponIds] },
      actorId: viewerId,
      kind: 'switched-off',
      undoUntil: { gte: now },
      undoneBy: null,
    },
    select: eventFields,
  });
}

// ------------------------------------------------------------------ uses (§10.3)

export interface UseFilter {
  couponId: string;
  status: 'all' | 'used' | 'on-hold' | 'given-back';
  from: Date | null;
  to: Date | null;
  first: boolean;
  q: string;
  offset: number;
  limit: number | null;
}

export interface UseRow {
  redemption_id: string;
  order_id: string;
  order_number: string;
  order_status: string;
  cancel_reason: string | null;
  placed_at: Date | null;
  order_created_at: Date;
  total_cents: number;
  food_discount_cents: number;
  delivery_discount_cents: number;
  discount_cents: number;
  redemption_status: 'RESERVED' | 'REDEEMED' | 'RELEASED';
  user_id: string | null;
  customer_name: string;
  banned: boolean;
  masked: boolean;
  first_order: boolean;
}

function usesWhere(filter: UseFilter) {
  const parts: Prisma.Sql[] = [Prisma.sql`u.coupon_id = ${filter.couponId}::uuid`];
  if (filter.status === 'used') parts.push(Prisma.sql`u.redemption_status = 'REDEEMED'`);
  if (filter.status === 'on-hold') parts.push(Prisma.sql`u.redemption_status = 'RESERVED'`);
  if (filter.status === 'given-back') parts.push(Prisma.sql`u.redemption_status = 'RELEASED'`);
  if (filter.from)
    parts.push(
      Prisma.sql`coalesce(u.placed_at, u.order_created_at) >= ${filter.from}::timestamp(3)`,
    );
  if (filter.to)
    parts.push(Prisma.sql`coalesce(u.placed_at, u.order_created_at) < ${filter.to}::timestamp(3)`);
  if (filter.first) parts.push(Prisma.sql`u.first_order`);
  if (filter.q) {
    const like = `%${escapeLike(filter.q)}%`;
    parts.push(
      Prisma.sql`(u.order_number ILIKE ${like} OR (NOT u.masked AND u.customer_name ILIKE ${like}))`,
    );
  }
  return Prisma.join(parts, ' AND ');
}

export async function findUses(ctx: DbContext, filter: UseFilter) {
  const where = usesWhere(filter);
  const total = await db(ctx).$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM coupon_use_directory u WHERE ${where}`;
  const page =
    filter.limit === null
      ? Prisma.empty
      : Prisma.sql`OFFSET ${filter.offset} LIMIT ${filter.limit}`;
  const rows = await db(ctx).$queryRaw<UseRow[]>`
    SELECT u.redemption_id::text AS redemption_id, u.order_id::text AS order_id, u.order_number, u.order_status,
      u.cancel_reason, u.placed_at, u.order_created_at, u.total_cents, u.food_discount_cents,
      u.delivery_discount_cents, u.discount_cents, u.redemption_status, u.user_id::text AS user_id,
      u.customer_name, u.banned, u.masked, u.first_order
    FROM coupon_use_directory u WHERE ${where}
    ORDER BY coalesce(u.placed_at, u.order_created_at) DESC, u.redemption_id DESC ${page}`;
  return { rows, total: total[0]?.n ?? 0 };
}

/** F11's flags for the customers on a page of uses. */
export async function userFlags(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return [];
  return db(ctx).$queryRaw<{ user_id: string; kind: string }[]>`
    SELECT user_id::text AS user_id, kind FROM app_user_flags(${[...ids]}::uuid[])`;
}

/** Orders in progress that applied the code (for the change review, A112.6). */
export function ordersInProgress(ctx: DbContext, couponId: string) {
  return db(ctx).order.findMany({
    where: {
      couponId,
      status: { in: ['PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'PICKED_UP'] },
    },
    orderBy: { createdAt: 'desc' },
    take: 3,
    select: { number: true, discountCents: true, deliveryDiscountCents: true, status: true },
  });
}

// ------------------------------------------------------------------ store credit (§10.5)

export interface CreditRow {
  coupon_id: string;
  user_id: string | null;
  customer_name: string;
  masked: boolean;
  cents: number;
  status: 'available' | 'on-hold' | 'used' | 'expired' | 'removed';
  use_order_number: string | null;
  source_order_id: string | null;
  source_order_number: string | null;
  case_id: string | null;
  case_number: bigint | null;
  parent_cents: number | null;
  ends_at: Date | null;
  removed_reason: string | null;
  last4: string;
}

/** Every store credit this reader may see, whatever the search: the Store credit tab's count. */
export async function countCredits(ctx: DbContext) {
  const rows = await db(ctx).$queryRaw<
    { n: number }[]
  >`SELECT count(*)::int AS n FROM store_credit_directory`;
  return rows[0]?.n ?? 0;
}

export async function findCredits(ctx: DbContext, q: string, offset: number, limit: number) {
  const like = `%${escapeLike(q)}%`;
  const where = q
    ? Prisma.sql`(s.last4 ILIKE ${like} OR (NOT s.masked AND s.customer_name ILIKE ${like}))`
    : Prisma.sql`TRUE`;
  const total = await db(ctx).$queryRaw<
    { n: number }[]
  >`SELECT count(*)::int AS n FROM store_credit_directory s WHERE ${where}`;
  const rows = await db(ctx).$queryRaw<CreditRow[]>`
    SELECT s.coupon_id::text AS coupon_id, s.user_id::text AS user_id, s.customer_name, s.masked, s.cents, s.status,
      s.use_order_number, s.source_order_id::text AS source_order_id, s.source_order_number,
      s.case_id::text AS case_id, s.case_number, s.parent_cents, s.ends_at, s.removed_reason, s.last4
    FROM store_credit_directory s WHERE ${where}
    ORDER BY s.created_at DESC, s.coupon_id DESC OFFSET ${offset} LIMIT ${limit}`;
  const summary = await db(ctx).$queryRaw<
    { available: number; customers: number; expiring: number }[]
  >`
    SELECT coalesce(sum(cents) FILTER (WHERE status = 'available'), 0)::int AS available,
      count(DISTINCT coalesce(user_id::text, customer_name)) FILTER (WHERE status = 'available')::int AS customers,
      coalesce(sum(cents) FILTER (WHERE status = 'available' AND ends_at IS NOT NULL
        AND ends_at <= app_now() + interval '30 days'), 0)::int AS expiring
    FROM store_credit_directory`;
  return {
    rows,
    total: total[0]?.n ?? 0,
    summary: summary[0] ?? { available: 0, customers: 0, expiring: 0 },
  };
}
