import 'server-only';
import type { SiteLink } from '@/lib/site-links';
import type { DbContext } from '@/server/db/context';
import { findDishBySlug } from './repo';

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

export async function verifySiteLink(
  ctx: DbContext,
  link: SiteLink,
): Promise<{ ok: true } | { ok: false; problem: 'dish-not-found' }> {
  if (link.kind !== 'dish') return { ok: true };
  return (await findDishBySlug(ctx, link.slug))
    ? { ok: true }
    : { ok: false, problem: 'dish-not-found' };
}

/** Whether a page path is one the storefront serves (otherwise the builder notes it). */
export function isKnownPage(path: string): boolean {
  return STOREFRONT_PREFIXES.some(
    (prefix) => path === prefix || (prefix !== '/' && path.startsWith(`${prefix}/`)),
  );
}
