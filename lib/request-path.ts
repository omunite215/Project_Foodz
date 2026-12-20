import { hasControlCharacters } from './text';

/**
 * The request header the proxy sets to the path and query a page was asked for. Read to build a
 * sign-in return path, which safeRedirectPath() cleans, and to leave the announcement bar off an
 * order's page; a forged value can do no harm (at worst a banner hides).
 */
export const REQUEST_PATH_HEADER = 'x-foodz-path';

/**
 * The request header the proxy sets, for a dish address (`/menu/<slug>`) only, to the query it
 * was asked with, so the dish layout can keep it on a redirect (F12.5 §8.3). Read through
 * forwardedSearch(), never as it comes.
 */
export const REQUEST_SEARCH_HEADER = 'x-foodz-search';

/** `/orders/<id>`, with or without a query; the orders list keeps the bar. */
export function isOrderPage(path: string | null): boolean {
  const pathname = (path ?? '').split('?')[0] ?? '';
  return /^\/orders\/[^/]+\/?$/.test(pathname);
}

const DISH_PATH = /^\/menu\/([^/?#]{1,200})$/;
const SEARCH_MAX = 1000;

/**
 * The dish address a page was asked for, from REQUEST_PATH_HEADER (§18.2): the decoded `<slug>`
 * of `/menu/<slug>`, its query left out; null for any other path, or one that doesn't decode.
 * Not checked as a dish address: the caller resolves it (resolveDishAddress answers `none`).
 */
export function requestedDishSlug(path: string | null): string | null {
  const pathname = (path ?? '').split('?')[0] ?? '';
  const encoded = DISH_PATH.exec(pathname)?.[1];
  if (encoded === undefined) return null;
  try {
    const slug = decodeURIComponent(encoded);
    return hasControlCharacters(slug) ? null : slug;
  } catch {
    return null;
  }
}

/**
 * The query from REQUEST_SEARCH_HEADER, safe to append to a redirect built from the snapshot
 * (T16): a `?` with something after it, no control character, at most 1000 characters; anything
 * else is dropped (''), never repaired.
 */
export function forwardedSearch(value: string | null): string {
  if (value === null || value.length < 2 || value.length > SEARCH_MAX) return '';
  return value.startsWith('?') && !hasControlCharacters(value) ? value : '';
}
