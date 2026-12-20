import 'server-only';
import { unstable_cache } from 'next/cache';
import { cookies } from 'next/headers';
import { cache } from 'react';
import { getActor, getSession } from '@/server/auth/session';
import { logger } from '@/server/logger';
import { getSiteTexts } from '@/server/modules/content/public';
import { getMyFavoriteIds } from '@/server/modules/favorites/service';
import { CATALOG_CACHE_TAG, catalogEpoch, MENU_CACHE_TAG } from '@/server/modules/menu/cache';
import {
  type CatalogSnapshot,
  catalogNow,
  readCatalogSnapshot,
} from '@/server/modules/menu/catalog';
import {
  campaignFrom,
  getDishBySlug,
  getStoreStatus,
  storefrontPromotions,
} from '@/server/modules/menu/service';
import type {
  CampaignBanner,
  StorefrontPromotions,
  StoreStatus,
} from '@/server/modules/menu/schema';
import { promotionsTimings } from '@/server/modules/promotions/timings';
import { CLOSED_BARS_COOKIE, parseClosedBars } from './closed-bars';
import { displayPhone } from './phone';

/*
 * Reads shared by the layout and the pages of one request. Each runs once per request (React
 * cache), so the header, footer and page agree on the same store status.
 *
 * The shell must render even when the database does not answer: these return null on failure
 * and the page shows its "unavailable" state instead of an error page.
 */

/**
 * The session as the shells need it, read on the server and never through the rate-limited
 * /api/auth routes, so a throttled client can never flip the header to "Sign in" (S2.1). If the
 * read fails, the shell still renders (signed out) and the failure is logged.
 */
export const loadSignedIn = cache(async () => {
  try {
    const session = await getSession();
    return session && !session.user.banned ? session : null;
  } catch (error) {
    logger.error({ err: error }, 'session unavailable');
    return null;
  }
});

/** Open/closed state, hours, contact details and footer links; null when unavailable. */
export const loadStoreStatus = cache(async (): Promise<StoreStatus | null> => {
  try {
    return await getStoreStatus();
  } catch (error) {
    logger.error({ err: error }, 'store status unavailable');
    return null;
  }
});

/*
 * The storefront catalog (F12 §8.2): one snapshot cached across requests, keyed by the Redis
 * catalog epoch so any process can make the next load fresh, and capped at 60 seconds for what
 * changes without a bump. `unstable_cache` because the app doesn't enable Cache Components; it
 * only works inside Next, which is why the uncached read stays the core.
 */
const cachedSnapshot = unstable_cache(
  // The epoch is only part of the key.
  async (_epoch: string) => readCatalogSnapshot(),
  ['catalog-snapshot'],
  { tags: [MENU_CACHE_TAG, CATALOG_CACHE_TAG], revalidate: promotionsTimings().cacheMaxSeconds },
);

/** The snapshot for this request (React cache: read once per request). */
export const loadCatalog = cache(async (): Promise<CatalogSnapshot> =>
  cachedSnapshot(await catalogEpoch()),
);

async function closedBarIds(): Promise<string[]> {
  try {
    return parseClosedBars((await cookies()).get(CLOSED_BARS_COOKIE)?.value);
  } catch {
    return [];
  }
}

/**
 * What each storefront page shows in the bar, on Home and at the top of the menu, decided per
 * request (never cached) at the database's clock, with that clock for the countdowns (S2.5). Null
 * when the catalog can't be read.
 */
export const loadStorefrontPromotions = cache(async (): Promise<StorefrontPromotions | null> => {
  try {
    const snapshot = await loadCatalog();
    const now = catalogNow(snapshot);
    return {
      serverNow: now.toISOString(),
      timeZone: snapshot.settings.timezone,
      ...storefrontPromotions(snapshot, now, await closedBarIds()),
    };
  } catch (error) {
    logger.error({ err: error }, 'promotions unavailable');
    return null;
  }
});

/** The announcement bar's campaign, or null (kept for pages that haven't moved to the above). */
export const loadAnnouncement = cache(async (): Promise<CampaignBanner | null> => {
  return (await loadStorefrontPromotions())?.bar ?? null;
});

/**
 * The signed-in customer's favorite dish ids, for hearts that are right in the first HTML (F3
 * S5.9); null when signed out or unavailable (hearts then start empty and fill from the browser).
 */
export const loadFavoriteIds = cache(async (): Promise<string[] | null> => {
  try {
    const actor = await getActor();
    if (actor.kind !== 'user') return null;
    return (await getMyFavoriteIds(actor)).ids;
  } catch (error) {
    logger.error({ err: error }, 'favorites unavailable');
    return null;
  }
});

/** "(617) 555-0142" and its tel: form, from the store settings. */
export function storePhone(status: StoreStatus | null): { display: string; tel: string } | null {
  if (!status?.store.phone) return null;
  const tel = status.store.phone.replace(/\s+/g, '');
  return { display: displayPhone(tel).display, tel };
}

/**
 * A running campaign by id, whatever its placement: the dish page names the code and the deal
 * of its offer (F3 S4.12). Null when it has ended or can't be read.
 */
export const loadCampaign = cache(async (campaignId: string): Promise<CampaignBanner | null> => {
  try {
    const snapshot = await loadCatalog();
    return campaignFrom(snapshot, campaignId, catalogNow(snapshot));
  } catch (error) {
    logger.error({ err: error }, 'campaign unavailable');
    return null;
  }
});

/** A dish page's data, shared by its layout (404 check), metadata and page. */
export const loadDish = cache((slug: string) => getDishBySlug(slug));

/** Runs a read and returns null instead of throwing, for sections that can show an error state. */
export async function readOrNull<T>(what: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    logger.error({ err: error }, `${what} unavailable`);
    return null;
  }
}

/** The site's search words and sharing picture (F15 C §8.3), or null when they can't be read. */
export const loadSiteTexts = cache(() => readOrNull('site texts', () => getSiteTexts()));
