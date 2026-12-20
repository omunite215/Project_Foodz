import 'server-only';
import type { SiteLink } from '@/lib/site-links';
import type { DbContext } from '@/server/db/context';
import { findLinkedDish } from './repo';

/*
 * What the link checker's syntax can't know (F12 §2.1): whether a dish address names a dish on
 * the menu, and whether a page path is one the storefront serves. An unknown page is a builder
 * note, not a refusal (open question 15); F15 adds published content pages to the list.
 */

/** The storefront's route prefixes a button may point at. */
export const STOREFRONT_PREFIXES = [
  '/',
  '/menu',
  '/blog',
  '/contact',
  '/about',
  '/faq',
  '/terms',
  '/privacy',
  '/account',
] as const;

/** The dish a button's address names (F12.5 §18.9): where it leads now, and whether it shows. */
export interface LinkedDish {
  title: string;
  /** Its address now, `/menu/<slug>`. */
  current: string;
  /** The button named an old address, which now redirects to `current`. */
  oldAddress: boolean;
  /** Hidden from the menu: customers don't see the button until it's put back. */
  hidden: boolean;
}

/**
 * A button to `/menu/<slug>` is accepted for the current or an old address of a dish on the menu
 * or hidden; a draft's address, like an unknown one, is `dish-not-found` (F12.5 §18.9).
 */
export async function verifySiteLink(
  ctx: DbContext,
  link: SiteLink,
): Promise<{ ok: true; dish: LinkedDish | null } | { ok: false; problem: 'dish-not-found' }> {
  if (link.kind !== 'dish') return { ok: true, dish: null };
  const dish = await findLinkedDish(ctx, link.slug);
  if (!dish) return { ok: false, problem: 'dish-not-found' };
  return {
    ok: true,
    dish: {
      title: dish.title,
      current: `/menu/${dish.slug}`,
      oldAddress: dish.slug !== link.slug,
      hidden: !dish.onMenu,
    },
  };
}

/** Whether a page path is one the storefront serves (otherwise the builder notes it). */
export function isKnownPage(path: string): boolean {
  return STOREFRONT_PREFIXES.some(
    (prefix) => path === prefix || (prefix !== '/' && path.startsWith(`${prefix}/`)),
  );
}
