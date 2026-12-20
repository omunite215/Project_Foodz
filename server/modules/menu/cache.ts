import 'server-only';
import { revalidatePath, revalidateTag, updateTag } from 'next/cache';
import { logger } from '@/server/logger';
import { redis, waitUntilReady } from '@/server/redis';

/** The cache tag the catalog's cached reads carry (F1 S4). */
export const MENU_CACHE_TAG = 'menu';
/** The storefront snapshot's tag (F12 §8.2). */
export const CATALOG_CACHE_TAG = 'catalog';

const EPOCH_KEY = 'catalog:epoch';

/*
 * The catalog epoch (F12 §8.2): a Redis counter read once per request and passed to the cached
 * snapshot as part of its key. Next's own tag expiry is per instance; the epoch is bumped from any
 * process (a job, a webhook, another instance), so the very next page load anywhere reads fresh.
 * With Redis down the key reads 'none' and the snapshot's 60-second life bounds staleness.
 *
 * A missing key (a flush, or a restart without persistence) starts again from the time in
 * milliseconds, never from 0: snapshots cached under the earlier epochs are still on disk, and a
 * repeated epoch would serve one of them as if it were fresh. The time alone isn't enough: each
 * bump adds 1, so a second loss within the same millisecond (or on a server whose clock is
 * behind) would start below epochs already handed out. The restart is also past the highest
 * epoch this process has seen.
 */
let highestSeen = 0;

function noteEpoch(epoch: string | number | null) {
  const value = Number(epoch);
  if (Number.isSafeInteger(value) && value > highestSeen) highestSeen = value;
}

async function startEpochIfMissing() {
  await redis.set(EPOCH_KEY, String(Math.max(Date.now(), highestSeen + 1)), 'NX');
}

export async function catalogEpoch(): Promise<string> {
  try {
    await waitUntilReady(redis, 300);
    let epoch = await redis.get(EPOCH_KEY);
    if (epoch === null) {
      await startEpochIfMissing();
      epoch = await redis.get(EPOCH_KEY);
    }
    noteEpoch(epoch);
    return epoch ?? 'none';
  } catch (error) {
    logger.warn({ err: error }, 'catalog epoch unavailable');
    return 'none';
  }
}

async function bumpCatalogEpoch() {
  try {
    await waitUntilReady(redis, 500);
    await startEpochIfMissing();
    noteEpoch(await redis.incr(EPOCH_KEY));
  } catch (error) {
    logger.warn({ err: error, alert: 'catalog-epoch' }, 'could not bump the catalog epoch');
  }
}

/**
 * Expires the storefront catalog after anything it shows changed (F12 §8.3): bumps the epoch,
 * then expires the tagged reads and the menu and home pages. `action` inside a Server Action
 * (`updateTag`); `anywhere` from a job or a route, where stale content must not be served once.
 */
export async function expireCatalog(where: 'action' | 'anywhere'): Promise<void> {
  await bumpCatalogEpoch();
  for (const tag of [MENU_CACHE_TAG, CATALOG_CACHE_TAG]) {
    try {
      if (where === 'action') updateTag(tag);
      else revalidateTag(tag, { expire: 0 });
    } catch (error) {
      logger.debug({ err: error, tag }, 'catalog tag not expired here');
    }
  }
  try {
    revalidatePath('/menu', 'layout');
    revalidatePath('/');
  } catch (error) {
    logger.debug({ err: error }, 'catalog paths not expired here');
  }
}

/** "86 it" and staff menu changes, inside a Server Action. */
export const expireMenuCache = () => expireCatalog('action');

/** The same from a background job or a route (F11 X4.1's ratings set aside). */
export const expireMenuCacheAnywhere = () => expireCatalog('anywhere');
