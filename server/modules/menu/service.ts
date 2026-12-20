import 'server-only';
import { z } from 'zod';
import { type DbContext, runAs } from '@/server/db/context';
import type { CampaignPlacement, Cuisine } from '@/server/db/enums';
import { logger } from '@/server/logger';
import {
  type Candidate,
  effectiveEnd,
  hiddenReason,
  placementAt,
} from '@/server/modules/campaigns/rules';
import type { CreditLine } from '@/lib/photo-credit';
import {
  type CatalogSnapshot,
  catalogNow,
  readCatalogSnapshot,
  type SnapshotCampaign,
  type SnapshotCoupon,
  type SnapshotDish,
} from './catalog';
import {
  isValidTimeZone,
  latestOpeningAtOrBefore,
  openState,
  pauseActive,
  weekdayAt,
} from './hours';
import { countSearchTerms, findSearchMatches, findSimilarTitles, findStoreSettings } from './repo';
import {
  type CampaignBanner,
  type CampaignCoupon,
  type CuisineCounts,
  cuisineSchema,
  type DishCard,
  type DishDetail,
  type DishIdsInput,
  dishIdsInput,
  type DishOffer,
  dishSlugSchema,
  type DishSuggestionsInput,
  dishSuggestionsInput,
  type FooterLinkGroup,
  footerLinkGroupSchema,
  menuSearchInput,
  type MenuSearchResult,
  openingHoursSchema,
  placementSchema,
  type StorefrontPromotions,
  type StoreStatus,
  WEEKDAYS,
} from './schema';
import { searchTerms } from './search';
import { CUISINES } from './urls';

/** Shown everywhere until it becomes a store setting. */
export const DELIVERY_PROMISE_MINUTES = 45;

const FALLBACK_TIME_ZONE = 'America/New_York';

/** The catalog is public and the same for everyone, so it is always read as an anonymous visitor. */
function readCatalog<T>(work: (ctx: DbContext) => Promise<T>) {
  return runAs({ kind: 'anonymous' }, work);
}

const SITE_PATH = /^\/(?![/\\])\S*$/;
const HTTPS_URL = /^https:\/\/\S+$/;

/** A path on this site, or an https URL (uploaded images, outside links in the footer). */
const isSafeLink = (value: string) => SITE_PATH.test(value) || HTTPS_URL.test(value);

/*
 * Every storefront read derives from a catalog snapshot and an instant (F12 §8.1). The snapshot
 * can be cached (lib/storefront-data.ts); what shows is always decided here at `at`. The exported
 * functions below keep their signatures over an uncached snapshot, so tests and jobs work
 * outside Next.
 */

// ------------------------------------------------------------------ coupons and offers

const asDate = (iso: string) => new Date(iso);

/** A campaign's code is only shown while it can be used. */
function isCouponLive(coupon: SnapshotCoupon, at: Date) {
  return (
    coupon.isActive &&
    asDate(coupon.startsAt) <= at &&
    (coupon.endsAt === null || asDate(coupon.endsAt) > at) &&
    (coupon.usageLimit === null || coupon.usedCount < coupon.usageLimit)
  );
}

function toCoupon(coupon: SnapshotCoupon): CampaignCoupon {
  return {
    code: coupon.code,
    description: coupon.description,
    type: coupon.type,
    percentOff: coupon.type === 'PERCENT' ? coupon.value : null,
    amountOffCents: coupon.type === 'FIXED' ? coupon.value : null,
    minSubtotalCents: coupon.minSubtotalCents,
    maxDiscountCents: coupon.maxDiscountCents,
    cuisines: coupon.cuisines,
    endsAt: coupon.endsAt,
    firstOrderOnly: coupon.firstOrderOnly,
  };
}

/** The campaign as the showing rules take it: live in its window, with its code's facts. */
function candidateOf(campaign: SnapshotCampaign, available: ReadonlySet<string>): Candidate {
  const coupon = campaign.coupon;
  return {
    id: campaign.id,
    title: campaign.title,
    placement: campaign.placement,
    status: 'live',
    startsAt: asDate(campaign.startsAt),
    endsAt: asDate(campaign.endsAt),
    priority: campaign.priority,
    coupon: coupon
      ? {
          code: coupon.code,
          isActive: coupon.isActive,
          startsAt: asDate(coupon.startsAt),
          endsAt: coupon.endsAt ? asDate(coupon.endsAt) : null,
          usageLimit: coupon.usageLimit,
          usedCount: coupon.usedCount,
        }
      : null,
    orderableDishes: campaign.dishIds.filter((id) => available.has(id)).length,
  };
}

const availableIds = (snapshot: CatalogSnapshot) =>
  new Set(snapshot.dishes.filter((dish) => dish.isAvailable).map((dish) => dish.id));

const effectiveEndOf = (campaign: SnapshotCampaign) =>
  effectiveEnd({
    endsAt: asDate(campaign.endsAt),
    coupon: campaign.coupon
      ? {
          code: campaign.coupon.code,
          isActive: campaign.coupon.isActive,
          startsAt: asDate(campaign.coupon.startsAt),
          endsAt: campaign.coupon.endsAt ? asDate(campaign.coupon.endsAt) : null,
          usageLimit: campaign.coupon.usageLimit,
          usedCount: campaign.coupon.usedCount,
        }
      : null,
  });

const runningAt = (campaign: SnapshotCampaign, at: Date) =>
  asDate(campaign.startsAt) <= at && at < asDate(campaign.endsAt);

/**
 * For each featured dish, the running campaign with a usable code that ends soonest (counting the
 * code's own end, §4.2), and only when that code covers the dish's cuisine: an empty list covers
 * every cuisine (F12.5 §8.2, S8.7).
 */
export function offersFrom(snapshot: CatalogSnapshot, at: Date) {
  const offers = new Map<string, DishOffer>();
  const cuisineOf = new Map(snapshot.dishes.map((dish) => [dish.id, dish.cuisine]));
  const running = snapshot.campaigns
    .filter((c) => c.coupon && runningAt(c, at) && isCouponLive(c.coupon, at))
    .map((c) => ({ campaign: c, end: effectiveEndOf(c) }))
    .toSorted((a, b) => +a.end - +b.end || a.campaign.id.localeCompare(b.campaign.id));
  for (const { campaign, end } of running) {
    const offer = { campaignId: campaign.id, title: campaign.title, endsAt: end.toISOString() };
    const cuisines = campaign.coupon?.cuisines ?? [];
    for (const id of campaign.dishIds) {
      const cuisine = cuisineOf.get(id);
      if (offers.has(id) || !cuisine) continue;
      if (cuisines.length === 0 || cuisines.includes(cuisine)) offers.set(id, offer);
    }
  }
  return offers;
}

// ------------------------------------------------------------------ dishes

interface CardContext {
  bestSellers: ReadonlySet<string>;
  offers: ReadonlyMap<string, DishOffer>;
  /** The latest opening at or before the render (F12.5 §8.2): "sold out today" counts from it. */
  todayOpensAt: Date | null;
}

const contextOf = (snapshot: CatalogSnapshot, at: Date): CardContext => ({
  bestSellers: new Set(snapshot.bestSellerIds),
  offers: offersFrom(snapshot, at),
  todayOpensAt: todayOpensAt(snapshot.settings, at),
});

const imagesOf = (images: string[]) => images.filter(isSafeLink);

/**
 * Sold out since today's opening, or from before it (U18): worked out at render, outside the
 * cache. A mark with no time, or no opening to compare with, counts as earlier.
 */
export function soldOutWhen(
  dish: Pick<SnapshotDish, 'isAvailable' | 'soldOutAt'>,
  opensAt: Date | null,
): 'today' | 'earlier' | null {
  if (dish.isAvailable) return null;
  if (!dish.soldOutAt || !opensAt) return 'earlier';
  return new Date(dish.soldOutAt) >= opensAt ? 'today' : 'earlier';
}

function toCard(row: SnapshotDish, context: CardContext): DishCard {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    cuisine: row.cuisine,
    priceCents: row.priceCents,
    image: imagesOf(row.images)[0] ?? null,
    ratingAvg:
      row.ratingCount > 0 ? Math.min(5, Math.max(0, Math.round(row.ratingAvg * 10) / 10)) : 0,
    ratingCount: row.ratingCount,
    isSpecial: row.isSpecial,
    isAvailable: row.isAvailable,
    isBestSeller: context.bestSellers.has(row.id),
    offer: context.offers.get(row.id) ?? null,
    tags: row.tags,
    soldOutWhen: soldOutWhen(row, context.todayOpensAt),
  };
}

/** Dish cards in the snapshot's order (cuisine, orderable first, then the menu order). */
export function menuFrom(
  snapshot: CatalogSnapshot,
  at: Date,
  filter: {
    cuisine?: Cuisine;
    availableOnly?: boolean;
    specialOnly?: boolean;
    ids?: readonly string[];
  } = {},
): DishCard[] {
  const context = contextOf(snapshot, at);
  const ids = filter.ids ? new Set(filter.ids) : null;
  return snapshot.dishes
    .filter(
      (dish) =>
        (!filter.cuisine || dish.cuisine === filter.cuisine) &&
        (!filter.availableOnly || dish.isAvailable) &&
        (!filter.specialOnly || dish.isSpecial) &&
        (!ids || ids.has(dish.id)),
    )
    .map((dish) => toCard(dish, context));
}

/** A dish page, or null for a slug that is unknown or not in canonical form. */
export function dishFrom(snapshot: CatalogSnapshot, slug: string, at: Date): DishDetail | null {
  const parsed = dishSlugSchema.safeParse(slug);
  if (!parsed.success) return null;
  const row = snapshot.dishes.find((dish) => dish.slug === parsed.data);
  if (!row) return null;
  return {
    ...toCard(row, contextOf(snapshot, at)),
    description: row.description,
    images: imagesOf(row.images),
    photos: row.photos.filter((photo) => isSafeLink(photo.url)),
    flavors: row.flavors,
    prepMinutes: row.prepMinutes,
  };
}

// ------------------------------------------------------------------ addresses (F12.5 §8.3)

export type DishAddress =
  /** Render the page. */
  | { kind: 'dish' }
  /** 308, one hop: an old address of a dish on the menu. */
  | { kind: 'redirect'; to: `/menu/${string}` }
  /** 404 with S2.3's page: a hidden dish's current or old address. */
  | { kind: 'hidden'; title: string; cuisine: Cuisine }
  /** Plain 404 that never names a dish: unknown, a draft's, a deleted dish's or not canonical. */
  | { kind: 'none' };

/**
 * What an address under /menu/ answers (H3.2, S2.1–S2.4). Drafts are in neither the dishes nor
 * the addresses of the snapshot, so a draft's address answers exactly as an unknown one.
 */
export function resolveDishAddress(snapshot: CatalogSnapshot, slug: string): DishAddress {
  if (!dishSlugSchema.safeParse(slug).success) return { kind: 'none' };
  if (snapshot.dishes.some((dish) => dish.slug === slug)) return { kind: 'dish' };
  const old = snapshot.addresses[slug];
  if (old?.state === 'on') return { kind: 'redirect', to: `/menu/${old.to}` };
  const hidden = snapshot.hiddenDishes.find((dish) => dish.slug === (old ? old.to : slug));
  return hidden
    ? { kind: 'hidden', title: hidden.title, cuisine: hidden.cuisine }
    : { kind: 'none' };
}

/** The hidden dish an address names, for S2.3's page; null for any other address. */
export async function hiddenDishByAddress(
  slug: string,
  at = new Date(),
): Promise<{ title: string; cuisine: Cuisine } | null> {
  const answer = resolveDishAddress(await readCatalogSnapshot(at), slug);
  return answer.kind === 'hidden' ? { title: answer.title, cuisine: answer.cuisine } : null;
}

// ------------------------------------------------------------------ photo credits (F12.5 §8.4)

export interface PhotoCreditEntry {
  dishId: string;
  slug: string;
  title: string;
  cuisine: Cuisine;
  /** The cover's address, for the row's small plate. */
  coverUrl: string | null;
  /** The dish's credited photos in gallery order. */
  photos: { url: string; credit: CreditLine }[];
}

/**
 * `/credits` (S7.4, U19): dishes on the menu in menu order (Korean, Thai, Vietnamese, each by
 * position), each with its credited photos; dishes with none are left out.
 */
export function photoCreditsFrom(snapshot: CatalogSnapshot): PhotoCreditEntry[] {
  return snapshot.dishes
    .toSorted(
      (a, b) =>
        CUISINES.indexOf(a.cuisine) - CUISINES.indexOf(b.cuisine) ||
        a.position - b.position ||
        a.title.localeCompare(b.title, 'en') ||
        a.id.localeCompare(b.id),
    )
    .flatMap((dish) => {
      const photos = dish.photos
        .filter((photo) => isSafeLink(photo.url))
        .flatMap((photo) => (photo.credit ? [{ url: photo.url, credit: photo.credit }] : []));
      if (photos.length === 0) return [];
      const cover = dish.photos.find((photo) => isSafeLink(photo.url));
      return [
        {
          dishId: dish.id,
          slug: dish.slug,
          title: dish.title,
          cuisine: dish.cuisine,
          coverUrl: cover?.url ?? null,
          photos,
        },
      ];
    });
}

export async function listPhotoCredits(at = new Date()): Promise<PhotoCreditEntry[]> {
  return photoCreditsFrom(await readCatalogSnapshot(at));
}

/**
 * The featured dish leads: the one whose offer ends soonest, otherwise the best seller,
 * otherwise the first by name.
 */
function featuredFirst(dishes: DishCard[]) {
  const soonest = dishes.reduce<DishCard | undefined>((best, dish) => {
    if (!dish.offer) return best;
    return best?.offer && best.offer.endsAt <= dish.offer.endsAt ? best : dish;
  }, undefined);
  const featured = soonest ?? dishes.find((dish) => dish.isBestSeller) ?? dishes[0];
  return featured ? [featured, ...dishes.filter((dish) => dish !== featured)] : dishes;
}

export function specialsFrom(snapshot: CatalogSnapshot, at: Date): DishCard[] {
  return featuredFirst(menuFrom(snapshot, at, { specialOnly: true, availableOnly: true }));
}

/** Other available dishes of the same cuisine, most ordered first. */
export function suggestionsFrom(
  snapshot: CatalogSnapshot,
  dish: { id: string; cuisine: Cuisine },
  limit: number,
  at: Date,
): DishCard[] {
  const context = contextOf(snapshot, at);
  return snapshot.dishes
    .filter((row) => row.cuisine === dish.cuisine && row.isAvailable && row.id !== dish.id)
    .toSorted((a, b) => b.soldCount - a.soldCount)
    .slice(0, limit)
    .map((row) => toCard(row, context));
}

/** Dishes on the menu per cuisine, sold-out ones included (S1.1's "Korean 12"). */
export function cuisineCountsFrom(snapshot: CatalogSnapshot): CuisineCounts {
  const counts: CuisineCounts = { KOREAN: 0, THAI: 0, VIETNAMESE: 0 };
  for (const dish of snapshot.dishes) counts[dish.cuisine] += 1;
  return counts;
}

/** Every dish of a cuisine, sold-out ones last (flagged, not hidden). */
export async function listDishesByCuisine(cuisine: Cuisine, at?: Date): Promise<DishCard[]> {
  const parsed = cuisineSchema.parse(cuisine);
  const snapshot = await readCatalogSnapshot(at);
  return menuFrom(snapshot, at ?? catalogNow(snapshot), { cuisine: parsed });
}

/**
 * The whole menu for one render of the menu page: Korean, Thai, then Vietnamese; within each,
 * available dishes first, then sold-out ones.
 */
export async function listMenu(at?: Date): Promise<DishCard[]> {
  const snapshot = await readCatalogSnapshot(at);
  return menuFrom(snapshot, at ?? catalogNow(snapshot));
}

/** How many dishes each cuisine tab holds, sold-out ones included. */
export async function countDishesByCuisine(): Promise<CuisineCounts> {
  return cuisineCountsFrom(await readCatalogSnapshot());
}

/** Dishes that can be ordered now, grouped by cuisine (Korean, Thai, Vietnamese). */
export async function listAvailableDishes(at?: Date): Promise<DishCard[]> {
  const snapshot = await readCatalogSnapshot(at);
  return menuFrom(snapshot, at ?? catalogNow(snapshot), { availableOnly: true });
}

/** Special dishes that can be ordered now, the featured one first and the rest by name. */
export async function listSpecials(at?: Date): Promise<DishCard[]> {
  const snapshot = await readCatalogSnapshot(at);
  return specialsFrom(snapshot, at ?? catalogNow(snapshot));
}

/** A dish page, or null for a slug that is unknown or not in canonical form. */
export async function getDishBySlug(slug: string, at?: Date): Promise<DishDetail | null> {
  if (!dishSlugSchema.safeParse(slug).success) return null;
  const snapshot = await readCatalogSnapshot(at);
  return dishFrom(snapshot, slug, at ?? catalogNow(snapshot));
}

/** Other available dishes of the same cuisine to suggest, for example when one is sold out. */
export async function listDishSuggestions(
  input: DishSuggestionsInput,
  at?: Date,
): Promise<DishCard[]> {
  const { id, cuisine, limit } = dishSuggestionsInput.parse(input);
  const snapshot = await readCatalogSnapshot(at);
  return suggestionsFrom(snapshot, { id, cuisine }, limit, at ?? catalogNow(snapshot));
}

/** Current price and availability of the given dishes. Ids that match no dish are left out. */
export async function listDishesByIds(input: DishIdsInput, at?: Date): Promise<DishCard[]> {
  const { ids } = dishIdsInput.parse(input);
  const snapshot = await readCatalogSnapshot(at);
  return menuFrom(snapshot, at ?? catalogNow(snapshot), { ids });
}

/**
 * Dish cards for ids the server already holds (a customer's favorites), without the 50-id cap
 * of the browser-facing check. Unknown ids are left out; the caller orders the result.
 */
export async function listDishCards(ids: readonly string[], at?: Date): Promise<DishCard[]> {
  if (ids.length === 0) return [];
  const snapshot = await readCatalogSnapshot(at);
  return menuFrom(snapshot, at ?? catalogNow(snapshot), { ids });
}

// ------------------------------------------------------------------ search (F3 S6)

const SEARCH_LIMIT = 50;
const SUGGESTION_LIMIT = 5;
/** word_similarity from which a dish name counts as close (bulgogy and Bulgogi score 0.75). */
const SUGGESTION_SCORE = 0.5;
const SUGGESTION_MIN_LETTERS = 3;

/**
 * Menu search across every cuisine: dish names, descriptions and cuisine names, without accents
 * or case, the last word matching as the start of a word, and close names when nothing matches
 * (S6.2 to S6.8). Called by the search action, and directly by the server render of
 * `/menu?q=...` (S6.13).
 */
export async function searchMenu(input: unknown): Promise<MenuSearchResult> {
  const { q } = menuSearchInput.parse(input);
  const terms = searchTerms(q);
  const { query } = terms;
  return readCatalog(async (ctx): Promise<MenuSearchResult> => {
    const counts = query ? await countSearchTerms(ctx, terms) : null;
    if (!counts || (counts.full_nodes === 0 && counts.prefix_nodes === 0)) {
      return { query, kind: 'all', ids: [], didYouMean: null };
    }
    const matches = await findSearchMatches(ctx, terms, SEARCH_LIMIT);
    if (matches.length > 0) {
      return { query, kind: 'matches', ids: matches.map((match) => match.id), didYouMean: null };
    }
    if (terms.letters >= SUGGESTION_MIN_LETTERS) {
      const similar = await findSimilarTitles(ctx, query, SUGGESTION_SCORE, SUGGESTION_LIMIT);
      const [best] = similar;
      if (best) {
        return {
          query,
          kind: 'suggestions',
          ids: similar.map((match) => match.id),
          didYouMean: best.title,
        };
      }
    }
    return { query, kind: 'none', ids: [], didYouMean: null };
  });
}

// ------------------------------------------------------------------ campaigns (F12 §4, §8)

function bannerOf(
  campaign: SnapshotCampaign,
  snapshot: CatalogSnapshot,
  context: CardContext,
): CampaignBanner {
  const byId = new Map(snapshot.dishes.map((dish) => [dish.id, dish]));
  const dishes = campaign.dishIds.flatMap((id) => {
    const dish = byId.get(id);
    return dish?.isAvailable ? [toCard(dish, context)] : [];
  });
  return {
    id: campaign.id,
    placement: campaign.placement,
    title: campaign.title,
    subtitle: campaign.subtitle,
    image: campaign.picture?.src ?? null,
    picture: campaign.picture,
    cta: campaign.cta,
    startsAt: campaign.startsAt,
    endsAt: effectiveEndOf(campaign).toISOString(),
    coupon: campaign.coupon ? toCoupon(campaign.coupon) : null,
    dishes,
  };
}

function shownIn(
  snapshot: CatalogSnapshot,
  placement: CampaignPlacement,
  at: Date,
): CampaignBanner[] {
  const available = availableIds(snapshot);
  const candidates = snapshot.campaigns.map((campaign) => candidateOf(campaign, available));
  const context = contextOf(snapshot, at);
  const byId = new Map(snapshot.campaigns.map((campaign) => [campaign.id, campaign]));
  return placementAt(placement, candidates, at).shown.flatMap((candidate) => {
    const campaign = byId.get(candidate.id);
    return campaign ? [bannerOf(campaign, snapshot, context)] : [];
  });
}

/**
 * What each placement shows at `at` (§4.1): the bar's first unless the visitor closed it (no
 * fallback to the one it outranks), up to 5 Home slides, and the top of the menu's first that
 * has a dish to order.
 */
export function storefrontPromotions(
  snapshot: CatalogSnapshot,
  at: Date,
  closedBars: readonly string[] = [],
): Pick<StorefrontPromotions, 'bar' | 'home' | 'menuTop'> {
  const [bar] = shownIn(snapshot, 'ANNOUNCEMENT_BAR', at);
  return {
    bar: bar && !closedBars.includes(bar.id) ? bar : null,
    home: shownIn(snapshot, 'HOME_CAROUSEL', at),
    menuTop: shownIn(snapshot, 'MENU_TOP', at)[0] ?? null,
  };
}

/**
 * A running campaign by id, whatever its placement and rank: the dish page names its code (F3
 * S4.12). Null when it has ended, or its code can't be used now.
 */
export function campaignFrom(
  snapshot: CatalogSnapshot,
  id: string,
  at: Date,
): CampaignBanner | null {
  const campaign = snapshot.campaigns.find((c) => c.id === id);
  if (!campaign || !runningAt(campaign, at)) return null;
  if (hiddenReason(candidateOf(campaign, availableIds(snapshot)), at)) return null;
  return bannerOf(campaign, snapshot, contextOf(snapshot, at));
}

/** The campaigns a placement shows at an instant, first first. */
export async function listActiveCampaigns(
  placement: CampaignPlacement,
  at?: Date,
): Promise<CampaignBanner[]> {
  const parsed = placementSchema.parse(placement);
  const snapshot = await readCatalogSnapshot(at);
  return shownIn(snapshot, parsed, at ?? catalogNow(snapshot));
}

// ------------------------------------------------------------------ store

function footerLinksOf(value: unknown): FooterLinkGroup[] {
  const parsed = z.array(footerLinkGroupSchema).safeParse(value);
  if (!parsed.success) {
    logger.error({ issues: parsed.error.issues }, 'footer links are invalid; none shown');
    return [];
  }
  return parsed.data
    .map((group) => ({
      title: group.title,
      links: group.links.filter((link) => isSafeLink(link.href)),
    }))
    .filter((group) => group.links.length > 0);
}

/**
 * Open or closed at an instant (now by default), with the weekly hours, contact details,
 * footer links and delivery basics.
 */
export async function getStoreStatus(at = new Date()): Promise<StoreStatus> {
  const settings = await readCatalog(findStoreSettings);
  if (!settings) throw new Error('Store settings are missing. Run the seed.');
  return statusFrom(settings, at);
}

/**
 * The latest opening at or before `at` in store time (F12.5 §8.2, §8.6), looking back up to a
 * week; null when the store has no hours. Invalid hours or zone are read as the status reads them.
 */
export function todayOpensAt(
  settings: Pick<CatalogSnapshot['settings'], 'openingHours' | 'timezone'>,
  at: Date,
): Date | null {
  const parsed = openingHoursSchema.safeParse(settings.openingHours);
  if (!parsed.success) return null;
  const zone = isValidTimeZone(settings.timezone) ? settings.timezone : FALLBACK_TIME_ZONE;
  return latestOpeningAtOrBefore(parsed.data, zone, at);
}

/** The storefront's store status from its snapshot (F12 §8.1). */
export const storeStatusFrom = (snapshot: CatalogSnapshot, at: Date) =>
  statusFrom(snapshot.settings, at);

function statusFrom(settings: CatalogSnapshot['settings'], at: Date): StoreStatus {
  const parsedHours = openingHoursSchema.safeParse(settings.openingHours);
  if (!parsedHours.success) {
    logger.error(
      { issues: parsedHours.error.issues },
      'opening hours are invalid; store shown as closed',
    );
  }
  const hours = parsedHours.success ? parsedHours.data : {};

  let timeZone = settings.timezone;
  if (!isValidTimeZone(timeZone)) {
    logger.error({ timeZone }, 'store time zone is invalid; using the default');
    timeZone = FALLBACK_TIME_ZONE;
  }

  const open = openState(hours, timeZone, at);
  const pause = settings.ordersPausedUntil
    ? {
        until: new Date(settings.ordersPausedUntil).toISOString(),
        untilClosing: settings.ordersPausedUntilClosing ?? false,
      }
    : null;
  return {
    timeZone,
    at: at.toISOString(),
    todayOpensAt: latestOpeningAtOrBefore(hours, timeZone, at)?.toISOString() ?? null,
    today: weekdayAt(at, timeZone),
    ...open,
    pause,
    paused: pauseActive(pause, open, at),
    weeklyHours: WEEKDAYS.map((weekday) => ({ weekday, hours: hours[weekday] ?? null })),
    store: {
      name: settings.storeName,
      addressText: settings.addressText,
      phone: settings.contactPhone,
      email: settings.contactEmail,
    },
    footerLinks: footerLinksOf(settings.footerLinks),
    texts: {
      contactLine: settings.contactLine ?? '',
      hoursNote: settings.hoursNote ?? null,
      footerLine: settings.footerLine ?? '',
    },
    delivery: {
      promiseMinutes: DELIVERY_PROMISE_MINUTES,
      radiusKm: settings.deliveryRadiusKm,
      baseFeeCents: settings.baseDeliveryFeeCents,
      perKmFeeCents: settings.perKmFeeCents,
    },
  };
}
