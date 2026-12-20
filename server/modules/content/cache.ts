import 'server-only';
import { revalidatePath, updateTag } from 'next/cache';
import { ITEMS, type ItemSlug } from '@/lib/content/items';
import { logger } from '@/server/logger';
import { expireCatalog } from '@/server/modules/menu/cache';

/** The tag site content's cached reads carry (F15 C §9, as F12's `catalog`). */
export const CONTENT_CACHE_TAG = 'content';

/**
 * After a publish, inside the Server Action: the content tag, the item's page and, for a site
 * text, F12's catalog snapshot (the footer, the contact page and every page's metadata read the
 * store settings through it). The public pages read the database on each request, so the next
 * load anywhere shows the new version.
 */
export async function expireContentCache(slug: ItemSlug): Promise<void> {
  try {
    updateTag(CONTENT_CACHE_TAG);
  } catch (error) {
    logger.debug({ err: error }, 'content tag not expired here');
  }
  const item = ITEMS[slug];
  if (item.kind === 'SITE_TEXT') {
    await expireCatalog('action');
    try {
      revalidatePath('/', 'layout');
    } catch (error) {
      logger.debug({ err: error }, 'site paths not expired here');
    }
    return;
  }
  try {
    revalidatePath(item.path);
    if (slug === 'terms' || slug === 'privacy') revalidatePath('/sitemap.xml');
  } catch (error) {
    logger.debug({ err: error, slug }, 'content path not expired here');
  }
}
