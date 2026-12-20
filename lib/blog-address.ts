import { slugify } from './dish-address';
import { BLOG_RESERVED } from './site-links';

/*
 * Post addresses (F13 §3.2, J9.1): the `/blog/<slug>` part of a post. 3 to 80 lowercase letters,
 * numbers and single hyphens, never one of the blog's own words. The editor fills it from the
 * title while the post has never been published; the server never invents one. No runtime
 * imports beyond the shared slug rules, so the browser and the server agree.
 */

export const POST_ADDRESS_MIN = 3;
export const POST_ADDRESS_MAX = 80;
export const POST_ADDRESS_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type PostAddressProblem = 'SLUG_INVALID' | 'SLUG_LENGTH' | 'SLUG_RESERVED';

function cutAtHyphen(slug: string, max: number): string {
  if (slug.length <= max) return slug;
  if (slug[max] === '-') return slug.slice(0, max);
  const head = slug.slice(0, max);
  const hyphen = head.lastIndexOf('-');
  return (hyphen > 0 ? head.slice(0, hyphen) : head).replace(/-+$/, '');
}

/** The address a title suggests: its slug, cut between words to fit 80. */
export function postAddressFromTitle(title: string): string {
  return cutAtHyphen(slugify(title), POST_ADDRESS_MAX);
}

/** What's wrong with an address already trimmed and lowercased, or null. */
export function postAddressProblem(slug: string): PostAddressProblem | null {
  if (!POST_ADDRESS_PATTERN.test(slug)) return 'SLUG_INVALID';
  if (slug.length < POST_ADDRESS_MIN || slug.length > POST_ADDRESS_MAX) return 'SLUG_LENGTH';
  if ((BLOG_RESERVED as readonly string[]).includes(slug)) return 'SLUG_RESERVED';
  return null;
}

export const POST_ADDRESS_WORDS: Record<PostAddressProblem, (slug: string) => string> = {
  SLUG_INVALID: () =>
    'Addresses use lowercase letters, numbers and hyphens, like five-winter-soups.',
  SLUG_LENGTH: () => 'Addresses need 3 to 80 characters.',
  SLUG_RESERVED: (slug) => `/blog/${slug} is used by the blog itself. Choose another.`,
};

/** "kimchi-2", "kimchi-3", … "-99", each kept within 80; null when every one is taken. */
export function freePostAddress(
  slug: string,
  taken: (candidate: string) => boolean,
): string | null {
  for (let n = 2; n <= 99; n++) {
    const suffix = `-${n}`;
    const base = cutAtHyphen(slug, POST_ADDRESS_MAX - suffix.length);
    if (!base) return null;
    const candidate = `${base}${suffix}`;
    if (!taken(candidate)) return candidate;
  }
  return null;
}
