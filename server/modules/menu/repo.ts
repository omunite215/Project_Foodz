import 'server-only';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import type { CampaignPlacement, Cuisine } from '@/server/db/enums';
import { liveCampaignWhere } from '@/server/modules/campaigns/live-filter';
import { onMenuWhere } from './on-menu';

/*
 * The menu, campaigns and store settings are public catalog data, read by the anonymous visitor
 * like anyone else. Row-level security keeps drafts from that reader (F12.5); every query here
 * also holds to the one rule for "on the menu" (§3), so a hidden dish is never shown either.
 */

const cardFields = {
  id: true,
  slug: true,
  title: true,
  cuisine: true,
  priceCents: true,
  images: true,
  ratingAvg: true,
  ratingCount: true,
  isSpecial: true,
  isAvailable: true,
} as const;

const detailFields = {
  ...cardFields,
  description: true,
  flavors: true,
  prepMinutes: true,
} as const;

const couponFields = {
  code: true,
  description: true,
  type: true,
  value: true,
  minSubtotalCents: true,
  maxDiscountCents: true,
  cuisines: true,
  usageLimit: true,
  usedCount: true,
  ownerUserId: true,
  isStoreCredit: true,
  isActive: true,
  startsAt: true,
  endsAt: true,
} as const;

/** Sold-out dishes after the others; the menu order within each group (F12.5 A135.3). */
const menuOrder = [
  { isAvailable: 'desc' as const },
  { position: 'asc' as const },
  { title: 'asc' as const },
];

export function findDishes(
  ctx: DbContext,
  filter: { cuisine?: Cuisine; specialOnly?: boolean; availableOnly?: boolean; ids?: string[] },
) {
  return db(ctx).menuItem.findMany({
    where: {
      ...onMenuWhere,
      cuisine: filter.cuisine,
      isSpecial: filter.specialOnly ? true : undefined,
      isAvailable: filter.availableOnly ? true : undefined,
      id: filter.ids ? { in: filter.ids } : undefined,
    },
    orderBy: filter.cuisine ? menuOrder : [{ cuisine: 'asc' }, ...menuOrder],
    select: cardFields,
  });
}

/**
 * The dish a campaign button's `/menu/<slug>` names, by its current or an old address (F12.5
 * §18.9). Unlike the storefront's reads it finds a hidden dish too, and says so with `onMenu`;
 * a draft is never found.
 */
export function findLinkedDish(ctx: DbContext, slug: string) {
  return db(ctx).menuItem.findFirst({
    where: { publishedAt: { not: null }, OR: [{ slug }, { oldSlugs: { some: { slug } } }] },
    select: { title: true, slug: true, onMenu: true },
  });
}

/** Other available dishes of the same cuisine, most ordered first. */
export function findSimilarDishes(
  ctx: DbContext,
  dish: { id: string; cuisine: Cuisine },
  limit: number,
) {
  return db(ctx).menuItem.findMany({
    where: { ...onMenuWhere, cuisine: dish.cuisine, isAvailable: true, id: { not: dish.id } },
    orderBy: [{ soldCount: 'desc' }, { title: 'asc' }],
    take: limit,
    select: cardFields,
  });
}

export async function countByCuisine(ctx: DbContext) {
  const groups = await db(ctx).menuItem.groupBy({
    by: ['cuisine'],
    where: onMenuWhere,
    _count: { id: true },
  });
  return groups.map((group) => ({ cuisine: group.cuisine, count: group._count.id }));
}

/** The most ordered dish of each cuisine (ties go to the first by name). */
export async function findBestSellerIds(ctx: DbContext): Promise<string[]> {
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT DISTINCT ON (cuisine) id::text AS id
    FROM menu_items
    WHERE on_menu AND sold_count > 0
    ORDER BY cuisine, sold_count DESC, title ASC`;
  return rows.map((row) => row.id);
}

/** Campaigns switched on whose schedule includes the instant, highest priority first. */
export function findActiveCampaigns(ctx: DbContext, placement: CampaignPlacement, at: Date) {
  return db(ctx).campaign.findMany({
    where: { placement, ...liveCampaignWhere(at) },
    orderBy: [{ priority: 'desc' }, { endsAt: 'asc' }, { id: 'asc' }],
    take: 10,
    select: {
      id: true,
      placement: true,
      title: true,
      subtitle: true,
      imageUrl: true,
      ctaLabel: true,
      ctaHref: true,
      startsAt: true,
      endsAt: true,
      couponId: true,
      coupon: { select: couponFields },
      menuItems: {
        where: { ...onMenuWhere, isAvailable: true },
        orderBy: { title: 'asc' },
        select: cardFields,
      },
    },
  });
}

/** Running campaigns that carry a coupon, with the dishes they feature, soonest to end first. */
export function findCouponCampaigns(ctx: DbContext, at: Date) {
  return db(ctx).campaign.findMany({
    where: { ...liveCampaignWhere(at), couponId: { not: null } },
    orderBy: [{ endsAt: 'asc' }, { id: 'asc' }],
    take: 50,
    select: {
      id: true,
      title: true,
      endsAt: true,
      coupon: { select: couponFields },
      menuItems: { where: onMenuWhere, select: { id: true } },
    },
  });
}

// ------------------------------------------------------------------ the catalog snapshot (F12 §8.1)

/**
 * Every dish on the menu with its card and page fields and its live photos, in the order customers
 * see: by cuisine, sold-out ones last, then the menu order and the name (F12.5 §8.1).
 */
export function findSnapshotDishes(ctx: DbContext) {
  return db(ctx).menuItem.findMany({
    where: onMenuWhere,
    orderBy: [{ cuisine: 'asc' }, ...menuOrder, { id: 'asc' }],
    select: {
      ...detailFields,
      soldCount: true,
      soldOutAt: true,
      tags: true,
      position: true,
      photos: {
        where: { removedAt: null },
        orderBy: { position: 'asc' },
        select: {
          id: true,
          url: true,
          alt: true,
          decorative: true,
          madeAs: true,
          creditSource: true,
          creditAuthor: true,
          creditAuthorUrl: true,
          creditOriginalUrl: true,
          creditTitle: true,
          creditLicense: true,
        },
      },
    },
  });
}

/**
 * Old addresses of dishes customers have seen (on the menu or hidden), with where they lead now.
 * Drafts have none, and row-level security keeps them from this reader anyway.
 */
export function findSnapshotAddresses(ctx: DbContext) {
  return db(ctx).$queryRaw<{ slug: string; to: string; on_menu: boolean }[]>`
    SELECT o.slug, m.slug AS "to", m.on_menu
    FROM menu_item_old_slugs o
    JOIN menu_items m ON m.id = o.menu_item_id
    WHERE m.published_at IS NOT NULL
    ORDER BY o.slug COLLATE "C"`;
}

/** Hidden dishes, by name: their pages say they aren't on the menu (S2.3). */
export function findHiddenDishes(ctx: DbContext) {
  return db(ctx).menuItem.findMany({
    where: { onMenu: false, publishedAt: { not: null } },
    orderBy: [{ title: 'asc' }, { id: 'asc' }],
    select: { slug: true, title: true, cuisine: true },
  });
}

/** The database's clock, as row-level security reads it for the rest of this transaction. */
export async function databaseNow(ctx: DbContext): Promise<Date> {
  const rows = await db(ctx).$queryRaw<{ now: Date }[]>`SELECT app_now() AS "now"`;
  return rows[0]?.now ?? new Date();
}

/** Campaigns showing at `at`, with their public code and their dishes by name. */
export function findSnapshotCampaigns(ctx: DbContext, at: Date) {
  return db(ctx).campaign.findMany({
    where: liveCampaignWhere(at),
    orderBy: [{ priority: 'desc' }, { endsAt: 'asc' }, { id: 'asc' }],
    take: 100,
    select: {
      id: true,
      placement: true,
      title: true,
      subtitle: true,
      imageUploadId: true,
      imageUrl: true,
      imageAlt: true,
      imageDecorative: true,
      ctaLabel: true,
      ctaHref: true,
      startsAt: true,
      endsAt: true,
      priority: true,
      couponId: true,
      coupon: { select: { id: true, firstOrderOnly: true, ...couponFields } },
      menuItems: {
        where: onMenuWhere,
        orderBy: { title: 'asc' },
        select: { id: true, slug: true },
      },
    },
  });
}

/** The keys of live campaigns' uploaded pictures (visitors can't read uploads themselves). */
export async function findCampaignPictureKeys(ctx: DbContext, ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await db(ctx).$queryRaw<{ campaign_id: string; key: string }[]>`
    SELECT campaign_id::text AS campaign_id, key FROM app_campaign_pictures(${ids}::uuid[])`;
  return new Map(rows.map((row) => [row.campaign_id, row.key]));
}

// ------------------------------------------------------------------ search (F3 S6)

/*
 * Search runs only on Postgres full-text and trigram matching. What the customer typed is
 * passed as a bound parameter to websearch_to_tsquery (which accepts any text) and to the
 * trigram functions; the prefix term is letters and digits only (see search.ts). The text
 * search configuration foodz_search ignores accents, case and English stop words.
 */

export interface SearchMatch {
  id: string;
  title: string;
}

interface SearchTermsInput {
  query: string;
  head: string;
  prefix: string | null;
}

/** How many terms each form of the query holds; 0 and 0 means there is nothing to search for. */
export async function countSearchTerms(ctx: DbContext, terms: SearchTermsInput) {
  const rows = await db(ctx).$queryRaw<{ full_nodes: number; prefix_nodes: number }[]>`
    SELECT
      numnode(websearch_to_tsquery('public.foodz_search', ${terms.query}))::int AS full_nodes,
      CASE WHEN ${terms.prefix}::text IS NULL THEN 0
        ELSE numnode(to_tsquery('public.foodz_search', ${terms.prefix}::text))::int
      END AS prefix_nodes`;
  return rows[0] ?? { full_nodes: 0, prefix_nodes: 0 };
}

/**
 * Full-text matches: the whole query, or every word but the last plus the last as the start of
 * a word. Available dishes first, then dishes whose name matches, then by rank and name.
 */
export function findSearchMatches(ctx: DbContext, terms: SearchTermsInput, limit: number) {
  return db(ctx).$queryRaw<SearchMatch[]>`
    WITH q AS (
      SELECT
        websearch_to_tsquery('public.foodz_search', ${terms.query}) AS whole,
        CASE WHEN ${terms.prefix}::text IS NULL THEN ''::tsquery
          ELSE websearch_to_tsquery('public.foodz_search', ${terms.head})
            && to_tsquery('public.foodz_search', ${terms.prefix}::text)
        END AS started
    ),
    hits AS (
      SELECT
        m.id,
        m.title,
        m.is_available,
        m.search_vector AS doc,
        q.whole,
        q.started,
        CASE WHEN numnode(q.whole) > 0 THEN m.search_vector @@ q.whole ELSE false END AS whole_hit,
        CASE WHEN numnode(q.started) > 0 THEN m.search_vector @@ q.started ELSE false END AS started_hit
      FROM menu_items m, q
      WHERE m.on_menu
    )
    SELECT id::text AS id, title
    FROM hits
    WHERE whole_hit OR started_hit
    ORDER BY
      is_available DESC,
      (
        CASE WHEN whole_hit THEN ts_filter(doc, '{a}') @@ whole ELSE false END
        OR CASE WHEN started_hit THEN ts_filter(doc, '{a}') @@ started ELSE false END
      ) DESC,
      ts_rank(doc, CASE WHEN whole_hit THEN whole ELSE started END) DESC,
      title ASC
    LIMIT ${limit}`;
}

/**
 * Close dish names for a query with no full-text match ("bulgogy", "pad tai"), compared without
 * accents. Best first.
 */
export async function findSimilarTitles(
  ctx: DbContext,
  query: string,
  minScore: number,
  limit: number,
) {
  await db(ctx)
    .$executeRaw`SELECT set_config('pg_trgm.word_similarity_threshold', ${String(minScore)}, true)`;
  return db(ctx).$queryRaw<(SearchMatch & { score: number })[]>`
    SELECT
      id::text AS id,
      title,
      word_similarity(foodz_unaccent(${query}), foodz_unaccent(title)) AS score
    FROM menu_items
    WHERE on_menu AND foodz_unaccent(${query}) <% foodz_unaccent(title)
    ORDER BY score DESC, is_available DESC, title ASC
    LIMIT ${limit}`;
}

export function findStoreSettings(ctx: DbContext) {
  return db(ctx).siteSettings.findUnique({
    where: { id: 1 },
    select: {
      storeName: true,
      addressText: true,
      contactPhone: true,
      contactEmail: true,
      footerLinks: true,
      // F15: the contact page's line, the hours note and the footer's line (Contact and footer).
      contactLine: true,
      hoursNote: true,
      footerLine: true,
      timezone: true,
      openingHours: true,
      deliveryRadiusKm: true,
      baseDeliveryFeeCents: true,
      perKmFeeCents: true,
      ordersPausedUntil: true,
      ordersPausedUntilClosing: true,
    },
  });
}
