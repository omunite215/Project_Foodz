import 'server-only';
import { Prisma } from '@/server/db/generated/client';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import { onMenuWhere } from '@/server/modules/menu/on-menu';
import type { CampaignPlacement } from './schema';

/*
 * Campaign data access (F12 §5–§7). Every write is a database function; reads run as the caller
 * under row-level security, with explicit fields.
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

/**
 * The database's clock, constant for the rest of this transaction. Starts, pauses and ends are
 * stamped by it, so every status is decided at it, never at this server's clock (which drifts).
 */
export async function databaseNow(ctx: DbContext): Promise<Date> {
  const rows = await db(ctx).$queryRaw<{ now: Date }[]>`SELECT app_now() AS "now"`;
  return rows[0]?.now ?? new Date();
}

/** The database's clock in the functions' ISO format (`app_iso`'s). */
const DB_NOW = Prisma.sql`to_char(app_now(), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

// ------------------------------------------------------------------ the database functions

export async function saveCampaign(
  ctx: DbContext,
  payload: Record<string, unknown>,
): Promise<Outcome> {
  return first(
    await db(ctx).$queryRaw`SELECT app_save_campaign(${JSON.stringify(payload)}::jsonb) AS r`,
  );
}

export async function quickAction(
  ctx: DbContext,
  campaignId: string,
  action: 'pause' | 'resume' | 'end-now',
  key: string,
  undoSeconds: number,
): Promise<Outcome> {
  return withDbNow(
    await db(ctx)
      .$queryRaw`SELECT app_campaign_quick(${campaignId}::uuid, ${action}, ${key}::uuid, ${undoSeconds}::integer) AS r, ${DB_NOW} AS at`,
  );
}

export async function undoCampaign(ctx: DbContext, eventId: string): Promise<Outcome> {
  return first(await db(ctx).$queryRaw`SELECT app_undo_campaign(${eventId}::uuid) AS r`);
}

export async function deleteDraft(
  ctx: DbContext,
  campaignId: string,
  expected: number,
): Promise<Outcome> {
  return first(
    await db(ctx)
      .$queryRaw`SELECT app_delete_campaign_draft(${campaignId}::uuid, ${expected}::integer) AS r`,
  );
}

export async function startCampaign(
  ctx: DbContext,
  campaignId: string,
  version: number,
): Promise<Outcome> {
  return first(
    await db(ctx)
      .$queryRaw`SELECT app_campaign_start(${campaignId}::uuid, ${version}::integer) AS r`,
  );
}

export async function endCampaign(
  ctx: DbContext,
  campaignId: string,
  version: number,
): Promise<Outcome> {
  return first(
    await db(ctx).$queryRaw`SELECT app_campaign_end(${campaignId}::uuid, ${version}::integer) AS r`,
  );
}

// ------------------------------------------------------------------ one campaign

const campaignFields = {
  id: true,
  placement: true,
  title: true,
  subtitle: true,
  couponId: true,
  imageUploadId: true,
  imageUrl: true,
  imageAlt: true,
  imageDecorative: true,
  ctaLabel: true,
  ctaHref: true,
  startsAt: true,
  endsAt: true,
  priority: true,
  publishedAt: true,
  firstLiveAt: true,
  endRecordedAt: true,
  pausedAt: true,
  pausedBy: true,
  endedEarlyAt: true,
  endedBy: true,
  version: true,
  scheduleVersion: true,
  createdAt: true,
  updatedAt: true,
  createdBy: true,
  updatedBy: true,
  menuItems: { orderBy: { title: 'asc' as const }, select: { id: true } },
} as const;

export type CampaignRecord = Prisma.CampaignGetPayload<{ select: typeof campaignFields }>;

export function findCampaign(ctx: DbContext, id: string) {
  return db(ctx).campaign.findUnique({ where: { id }, select: campaignFields });
}

export function findCampaigns(ctx: DbContext, ids: readonly string[]) {
  return db(ctx).campaign.findMany({ where: { id: { in: [...ids] } }, select: campaignFields });
}

const couponFacts = {
  id: true,
  code: true,
  description: true,
  type: true,
  value: true,
  maxDiscountCents: true,
  minSubtotalCents: true,
  cuisines: true,
  ownerUserId: true,
  isStoreCredit: true,
  isActive: true,
  startsAt: true,
  endsAt: true,
  usageLimit: true,
  usedCount: true,
  perUserLimit: true,
  firstOrderOnly: true,
} as const;

export type CouponFactsRow = Prisma.CouponGetPayload<{ select: typeof couponFacts }>;

export function findCoupons(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return db(ctx).coupon.findMany({ where: { id: { in: [...ids] } }, select: couponFacts });
}

/** Dishes by id whatever their state, with it: a featured dish may be hidden since (F12.5 §18.9). */
export function findDishes(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return db(ctx).menuItem.findMany({
    where: { id: { in: [...ids] } },
    select: {
      id: true,
      slug: true,
      title: true,
      cuisine: true,
      priceCents: true,
      isAvailable: true,
      onMenu: true,
      publishedAt: true,
    },
  });
}

export function findAllDishes(ctx: DbContext) {
  return db(ctx).menuItem.findMany({
    where: onMenuWhere,
    orderBy: [{ cuisine: 'asc' }, { title: 'asc' }],
    select: {
      id: true,
      slug: true,
      title: true,
      cuisine: true,
      priceCents: true,
      isAvailable: true,
    },
  });
}

export function findUpload(ctx: DbContext, id: string) {
  return db(ctx).upload.findUnique({
    where: { id },
    select: {
      id: true,
      key: true,
      purpose: true,
      bucket: true,
      status: true,
      ownerId: true,
      createdAt: true,
    },
  });
}

// ------------------------------------------------------------------ candidates for what shows

/**
 * Published campaigns of the placements that aren't ended early and whose window touches
 * [from, to): the showing rules' candidates, with their code's facts and their dishes.
 */
export function findCandidates(
  ctx: DbContext,
  filter: { placements?: readonly CampaignPlacement[]; from: Date; to: Date },
) {
  return db(ctx).campaign.findMany({
    where: {
      publishedAt: { not: null },
      endedEarlyAt: null,
      startsAt: { lt: filter.to },
      endsAt: { gt: filter.from },
      ...(filter.placements && { placement: { in: [...filter.placements] } }),
    },
    orderBy: [{ priority: 'desc' }, { endsAt: 'asc' }, { id: 'asc' }],
    take: 500,
    select: {
      ...campaignFields,
      coupon: { select: couponFacts },
      menuItems: {
        orderBy: { title: 'asc' },
        select: { id: true, title: true, isAvailable: true },
      },
    },
  });
}

export type CandidateRow = Awaited<ReturnType<typeof findCandidates>>[number];

// ------------------------------------------------------------------ the list (§6.1)

export interface ListFilter {
  tab: 'live' | 'scheduled' | 'paused' | 'drafts' | 'ended';
  q: string;
  /** The code prefix `q` reads as (F3's normalisation), or '' when it can't be one. */
  codePrefix: string;
  placement: CampaignPlacement | null;
  sort: 'start' | 'end' | 'edited';
  dir: 'asc' | 'desc';
  offset: number;
  limit: number;
}

const TAB_STATUS: Record<ListFilter['tab'], string> = {
  live: 'live',
  scheduled: 'scheduled',
  paused: 'paused',
  drafts: 'draft',
  ended: 'ended',
};

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

function listWhere(filter: Omit<ListFilter, 'tab' | 'sort' | 'dir' | 'offset' | 'limit'>) {
  const parts: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (filter.placement)
    parts.push(Prisma.sql`c.placement = ${filter.placement}::"CampaignPlacement"`);
  if (filter.q) {
    const like = `%${escapeLike(filter.q)}%`;
    const code = filter.codePrefix ? `${escapeLike(filter.codePrefix)}%` : null;
    parts.push(
      code
        ? Prisma.sql`(foodz_unaccent(lower(c.title)) LIKE foodz_unaccent(lower(${like})) OR k.code LIKE ${code})`
        : Prisma.sql`foodz_unaccent(lower(c.title)) LIKE foodz_unaccent(lower(${like}))`,
    );
  }
  return Prisma.join(parts, ' AND ');
}

/** The page's ids in order, and the total, for one tab. */
export async function findListPage(ctx: DbContext, filter: ListFilter) {
  const where = listWhere(filter);
  const status = TAB_STATUS[filter.tab];
  const dir = filter.dir === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const column =
    filter.sort === 'start'
      ? Prisma.sql`c.starts_at`
      : filter.sort === 'end'
        ? filter.tab === 'ended'
          ? Prisma.sql`coalesce(c.ended_early_at, c.ends_at)`
          : Prisma.sql`c.ends_at`
        : Prisma.sql`c.updated_at`;
  const rows = await db(ctx).$queryRaw<{ id: string; total: number }[]>`
    SELECT c.id::text AS id, count(*) OVER ()::int AS total
    FROM campaigns c
    LEFT JOIN coupons k ON k.id = c.coupon_id
    WHERE ${where} AND app_campaign_status(c, app_now()) = ${status}
    ORDER BY ${column} ${dir} NULLS LAST, c.id ASC
    OFFSET ${filter.offset} LIMIT ${filter.limit}`;
  return { ids: rows.map((row) => row.id), total: rows[0]?.total ?? 0 };
}

/** Totals per tab, independent of search and placement. */
export async function countByStatus(ctx: DbContext) {
  const rows = await db(ctx).$queryRaw<{ status: string; n: number }[]>`
    SELECT app_campaign_status(c, app_now()) AS status, count(*)::int AS n
    FROM campaigns c GROUP BY 1`;
  return new Map(rows.map((row) => [row.status, row.n]));
}

// ------------------------------------------------------------------ names, versions and events

export async function staffNames(ctx: DbContext, ids: readonly (string | null)[]) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map<string, string>();
  const rows = await db(ctx).$queryRaw<{ id: string; name: string }[]>`
    SELECT id::text AS id, name FROM app_staff_names(${unique}::uuid[])`;
  return new Map(rows.map((row) => [row.id, row.name]));
}

const versionFields = {
  id: true,
  campaignId: true,
  version: true,
  kind: true,
  placement: true,
  title: true,
  subtitle: true,
  couponId: true,
  dishIds: true,
  imageUploadId: true,
  imageUrl: true,
  imageAlt: true,
  imageDecorative: true,
  ctaLabel: true,
  ctaHref: true,
  startsAt: true,
  endsAt: true,
  priority: true,
  changedFields: true,
  restoredFrom: true,
  duplicatedFrom: true,
  actorKind: true,
  actorId: true,
  actorName: true,
  actorRole: true,
  at: true,
} as const;

export type VersionRow = Prisma.CampaignVersionGetPayload<{ select: typeof versionFields }>;

export function latestVersions(ctx: DbContext, campaignIds: readonly string[]) {
  if (campaignIds.length === 0) return Promise.resolve([]);
  return db(ctx).campaignVersion.findMany({
    where: { campaignId: { in: [...campaignIds] } },
    orderBy: [{ campaignId: 'asc' }, { version: 'desc' }],
    distinct: ['campaignId'],
    select: versionFields,
  });
}

export function findVersion(ctx: DbContext, campaignId: string, version: number) {
  return db(ctx).campaignVersion.findUnique({
    where: { campaignId_version: { campaignId, version } },
    select: versionFields,
  });
}

export function versionsPage(
  ctx: DbContext,
  campaignId: string,
  before: Date | null,
  take: number,
) {
  return db(ctx).campaignVersion.findMany({
    where: { campaignId, ...(before && { at: { lt: before } }) },
    // Version order, not time: the database clock can step back between two saves.
    orderBy: { version: 'desc' },
    take,
    select: versionFields,
  });
}

const eventFields = {
  id: true,
  campaignId: true,
  kind: true,
  scheduleVersion: true,
  actorKind: true,
  actorId: true,
  actorName: true,
  actorRole: true,
  data: true,
  undoUntil: true,
  undoOf: true,
  at: true,
} as const;

export type EventRow = Prisma.CampaignEventGetPayload<{ select: typeof eventFields }>;

export function eventsPage(ctx: DbContext, campaignId: string, before: Date | null, take: number) {
  return db(ctx).campaignEvent.findMany({
    where: { campaignId, ...(before && { at: { lt: before } }) },
    // Insertion order: ids are random, and the database clock can step back.
    orderBy: { seq: 'desc' },
    take,
    select: eventFields,
  });
}

export function latestEvent(ctx: DbContext, campaignId: string) {
  return db(ctx).campaignEvent.findFirst({
    where: { campaignId },
    // Insertion order: ids are random, and the database clock can step back.
    orderBy: { seq: 'desc' },
    select: eventFields,
  });
}

export function findEvent(ctx: DbContext, id: string) {
  return db(ctx).campaignEvent.findUnique({ where: { id }, select: eventFields });
}

/** The viewer's own pauses and early ends still inside their undo window, not undone. */
export function openUndos(
  ctx: DbContext,
  campaignIds: readonly string[],
  viewerId: string,
  now: Date,
) {
  if (campaignIds.length === 0) return Promise.resolve([]);
  return db(ctx).campaignEvent.findMany({
    where: {
      campaignId: { in: [...campaignIds] },
      actorId: viewerId,
      kind: { in: ['paused', 'ended-early'] },
      undoUntil: { gte: now },
      undoneBy: null,
    },
    select: eventFields,
  });
}

/** The campaigns that duplicated another, for "Duplicated from …". */
export function titlesOf(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return db(ctx).campaign.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, title: true },
  });
}

// ------------------------------------------------------------------ the sweep (§7)

/** Published campaigns whose start passed without being recorded, or whose end passed. */
export async function findDue(ctx: DbContext) {
  return db(ctx).$queryRaw<{ id: string; schedule_version: number; step: 'start' | 'end' }[]>`
    SELECT id::text AS id, schedule_version, 'end' AS step FROM campaigns
    WHERE published_at IS NOT NULL AND ended_early_at IS NULL AND end_recorded_at IS NULL
      AND ends_at <= app_now()
    UNION ALL
    SELECT id::text, schedule_version, 'start' FROM campaigns
    WHERE published_at IS NOT NULL AND paused_at IS NULL AND ended_early_at IS NULL
      AND first_live_at IS NULL AND starts_at <= app_now() AND ends_at > app_now()
    ORDER BY 1
    LIMIT 200`;
}
