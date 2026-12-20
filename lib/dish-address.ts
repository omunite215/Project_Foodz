/*
 * Dish addresses (F12.5 §2.1, H3): the `/menu/<slug>` part of a dish page. New addresses are 2 to
 * 60 lowercase letters, numbers and single hyphens; older ones may be longer and are still read
 * (F1's limit). No runtime imports, so the browser, the server and the seed share it.
 */

export const DISH_ADDRESS_MIN = 2;
export const DISH_ADDRESS_MAX = 60;
export const DISH_ADDRESS_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A URL slug from a dish name. Accents are dropped: "Bánh Khọt" becomes "banh-khot". */
export const slugify = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    // The one Vietnamese letter that does not decompose into a base letter and an accent.
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** Cuts a slug to `max` at the last hyphen that fits; a single longer word is cut hard. */
function cutAtHyphen(slug: string, max: number): string {
  if (slug.length <= max) return slug;
  // A hyphen right after the cut means the cut falls between words.
  if (slug[max] === '-') return slug.slice(0, max);
  const head = slug.slice(0, max);
  const hyphen = head.lastIndexOf('-');
  return (hyphen > 0 ? head.slice(0, hyphen) : head).replace(/-+$/, '');
}

/** The address a name suggests: its slug, at most 60 characters, cut between words. */
export function addressFromName(name: string): string {
  return cutAtHyphen(slugify(name), DISH_ADDRESS_MAX);
}

/** What's wrong with an address already trimmed and lowercased, or null. */
export function addressProblem(slug: string): 'missing' | 'length' | 'pattern' | null {
  if (slug.length === 0) return 'missing';
  if (slug.length < DISH_ADDRESS_MIN || slug.length > DISH_ADDRESS_MAX) return 'length';
  return DISH_ADDRESS_PATTERN.test(slug) ? null : 'pattern';
}

export const isDishAddress = (slug: string) => addressProblem(slug) === null;

/**
 * A free address near a taken one: "kimchi-2", "kimchi-3", … up to "-99", each kept within 60
 * by cutting the base between words. Null when every one is taken.
 */
export function freeAddressSuggestion(
  slug: string,
  taken: (candidate: string) => boolean,
): string | null {
  for (let n = 2; n <= 99; n++) {
    const suffix = `-${n}`;
    const base = cutAtHyphen(slug, DISH_ADDRESS_MAX - suffix.length);
    if (!base) return null;
    const candidate = `${base}${suffix}`;
    if (!taken(candidate)) return candidate;
  }
  return null;
}
