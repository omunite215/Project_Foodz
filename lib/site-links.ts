/*
 * The one link checker (F12 §2.1, Z2.3): a campaign's button, and later blog and footer links
 * (F13, F15), are paths on this site; pictures are a site path or an https address on a host the
 * page's CSP allows. Pure and import-free, so the builder's typed-path hint and the server use
 * the same rule and the same words. What syntax can't know (whether a dish exists) is the
 * server's (`server/modules/menu/links.ts`).
 */

export const SITE_LINK_MAX = 200;
export const PICTURE_URL_MAX = 2048;

export type SiteCuisine = 'KOREAN' | 'THAI' | 'VIETNAMESE';

export type SiteLink =
  | { kind: 'menu' }
  | { kind: 'menuTab'; cuisine: SiteCuisine }
  | { kind: 'dish'; slug: string }
  | { kind: 'page'; path: string };

export type SiteLinkProblem =
  | 'not-site-path'
  | 'not-storefront'
  | 'too-long'
  | 'dish-slug-invalid'
  | 'unknown-cuisine';

export type PictureLink = { kind: 'site-path' | 'https'; href: string };

// The menu routes' own slug rule (`dishSlugSchema`): lowercase, digits, single hyphens, ≤ 100.
const DISH_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DISH_SLUG_MAX = 100;
// Any whitespace (Unicode spaces included), control or invisible format character anywhere.
const HIDDEN_OR_SPACE = /[\s\p{Cc}\p{Cf}\p{Zs}]/u;
// The parts of the site that aren't the storefront: staff, partners, the API and anything the
// framework or the server keeps under `_` or `.`. A button sends every visitor there, signed in.
const NOT_STOREFRONT = /^\/(?:(?:api|admin|partner)(?:\/|$)|[_.])/i;
// A `.` or `..` segment, which the browser resolves away before it asks for the page.
const DOT_SEGMENT = /\/\.{1,2}(?:\/|$)/;
const CUISINES: Record<string, SiteCuisine> = {
  korean: 'KOREAN',
  thai: 'THAI',
  vietnamese: 'VIETNAMESE',
};

/**
 * A path on the storefront, exactly one leading `/`, read as the menu, a menu tab, a dish or a
 * page. Staff, partner, API and framework paths are refused (`not-storefront`).
 */
export function parseSiteLink(
  raw: string,
): { ok: true; href: string; link: SiteLink } | { ok: false; problem: SiteLinkProblem } {
  const href = raw.trim();
  if (!href.startsWith('/') || href.startsWith('//') || href.startsWith('/\\')) {
    return { ok: false, problem: 'not-site-path' };
  }
  if (HIDDEN_OR_SPACE.test(href)) return { ok: false, problem: 'not-site-path' };
  if (href.length > SITE_LINK_MAX) return { ok: false, problem: 'too-long' };

  const hashAt = href.indexOf('#');
  const beforeHash = hashAt === -1 ? href : href.slice(0, hashAt);
  const queryAt = beforeHash.indexOf('?');
  const path = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
  const query = queryAt === -1 ? null : beforeHash.slice(queryAt + 1);

  // A path the browser would read as another one (`/blog/../admin`, `/blog\..\api`, `/%61pi`)
  // is refused before the storefront check, so the check reads the path that would be asked for.
  if (DOT_SEGMENT.test(path) || path.includes('\\') || path.includes('%')) {
    return { ok: false, problem: 'not-site-path' };
  }
  if (NOT_STOREFRONT.test(path)) return { ok: false, problem: 'not-storefront' };

  if (path === '/menu') {
    if (query === null || query === '') return { ok: true, href, link: { kind: 'menu' } };
    const match = /^cuisine=([a-z]+)$/.exec(query);
    const cuisine = match?.[1] ? CUISINES[match[1]] : undefined;
    if (!cuisine) return { ok: false, problem: 'unknown-cuisine' };
    return { ok: true, href, link: { kind: 'menuTab', cuisine } };
  }
  if (path.startsWith('/menu/')) {
    const slug = path.slice('/menu/'.length);
    // Deeper paths under /menu/ are the legacy redirects, never a link target.
    if (slug.includes('/')) return { ok: false, problem: 'not-site-path' };
    if (!DISH_SLUG.test(slug) || slug.length > DISH_SLUG_MAX) {
      return { ok: false, problem: 'dish-slug-invalid' };
    }
    return { ok: true, href, link: { kind: 'dish', slug } };
  }
  return { ok: true, href, link: { kind: 'page', path } };
}

/**
 * A picture on this site: an image file under the public image folders, never a page or an API
 * route a visitor's browser would call with its cookies. The migration's CHECK holds the same rule.
 */
const SITE_PICTURE =
  /^\/(?:images|Menu|Home|Blog|illustrations|Icons|Logo)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:webp|png|jpe?g|gif|svg|avif)$/;

/**
 * A picture: an image file on this site (`SITE_PICTURE`), or an `https:` address with a host, no
 * user or password, nothing hidden, ≤ 2048 characters, on one of `allowedHosts` (the CSP's image
 * hosts).
 */
export function parsePictureLink(
  raw: string,
  allowedHosts: readonly string[],
): { ok: true; link: PictureLink } | { ok: false } {
  const href = raw.trim();
  if (href.length === 0 || href.length > PICTURE_URL_MAX || HIDDEN_OR_SPACE.test(href)) {
    return { ok: false };
  }
  if (href.startsWith('/')) {
    return SITE_PICTURE.test(href)
      ? { ok: true, link: { kind: 'site-path', href } }
      : { ok: false };
  }
  if (!href.toLowerCase().startsWith('https://')) return { ok: false };
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { ok: false };
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    return { ok: false };
  }
  const host = url.host.toLowerCase();
  if (!allowedHosts.some((allowed) => allowed.toLowerCase() === host)) return { ok: false };
  return { ok: true, link: { kind: 'https', href } };
}

/** The builder's refusal words (design 2.8). */
export const SITE_LINK_WORDS: Record<SiteLinkProblem, (href: string) => string> = {
  'not-site-path': () =>
    'Links must be a page on this site, starting with /. For example /menu?cuisine=thai.',
  'not-storefront': (href) =>
    `${href} isn't a page customers can open. Link to a page on the site, like /menu or /blog.`,
  'too-long': () => `Keep the link to ${SITE_LINK_MAX} characters.`,
  'dish-slug-invalid': () =>
    'Dish addresses use lowercase letters, numbers and hyphens, like /menu/pad-thai.',
  'unknown-cuisine': (href) =>
    `${href} isn't a tab on the menu. Choose Korean, Thai or Vietnamese.`,
};

/** "/menu/bulgogi-xl isn't a dish on the menu." */
export const dishNotFoundWords = (href: string) => `${href} isn't a dish on the menu.`;

/** The picture refusal (design 3.6, IMAGE_LINK_INVALID). */
export const PICTURE_LINK_WORDS = 'Pictures must be uploaded here or come from an https address.';

// ------------------------------------------------------------------ blog links (F13 §2.2)

/** Words the blog's own routes use; no post may take one as its address. */
export const BLOG_RESERVED = ['tag', 'tags', 'page', 'feed', 'rss', 'search', 'preview'] as const;

const POST_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EXTERNAL_MAX = 2048;

export type ContentLinkProblem =
  | 'not-allowed'
  | 'post-slug-invalid'
  | 'anchor-invalid'
  | SiteLinkProblem;

/**
 * F15's additions (C §3.2), passed only by site content's callers so F12's builder and F13's
 * posts behave as built: the two partner pages by exact match, and strict section anchors.
 */
export interface ContentLinkOptions {
  partnerPages?: boolean;
  anchors?: 'strict';
}

/** The partner pages a site page may link to, exactly as written (an optional `#anchor`). */
const PARTNER_PAGES = new Set(['/partner/terms', '/partner/privacy']);
const ANCHOR = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ANCHOR_MAX = 64;

export type ContentLink =
  | SiteLink
  | { kind: 'post'; slug: string }
  | { kind: 'external'; href: string; host: string };

/**
 * A link in a post's body (U5, A149.2): a path on the storefront (a post at `/blog/<slug>`, a
 * dish, the menu or a page), or a secure website: `https://`, a host with a dot, no user or
 * password, nothing hidden, at most 2,048 characters. Everything else (`http:`, `javascript:`,
 * `data:`, `//…`, `/\…`) is `not-allowed`. Pure, so the link dialog and the server agree.
 */
export function parseContentLink(
  raw: string,
  options: ContentLinkOptions = {},
): { ok: true; href: string; link: ContentLink } | { ok: false; problem: ContentLinkProblem } {
  const href = raw.trim();
  if (href.length === 0) return { ok: false, problem: 'not-allowed' };
  if (href.startsWith('/')) {
    if (href.startsWith('//') || href.startsWith('/\\'))
      return { ok: false, problem: 'not-allowed' };
    if (options.anchors === 'strict' && href.includes('#')) {
      const fragment = href.slice(href.indexOf('#') + 1);
      if (!ANCHOR.test(fragment) || fragment.length > ANCHOR_MAX) {
        return { ok: false, problem: 'anchor-invalid' };
      }
    }
    if (options.partnerPages) {
      const path = href.includes('#') ? href.slice(0, href.indexOf('#')) : href;
      if (PARTNER_PAGES.has(path)) return { ok: true, href, link: { kind: 'page', path } };
    }
    const site = parseSiteLink(href);
    if (!site.ok) return { ok: false, problem: site.problem };
    if (site.link.kind === 'page') {
      const match = /^\/blog\/([^/?#]+)$/.exec(site.link.path);
      const slug = match?.[1];
      if (slug && href === site.link.path && !(BLOG_RESERVED as readonly string[]).includes(slug)) {
        if (!POST_SLUG.test(slug) || slug.length < 3 || slug.length > 80) {
          return { ok: false, problem: 'post-slug-invalid' };
        }
        return { ok: true, href, link: { kind: 'post', slug } };
      }
    }
    return site;
  }
  if (href.length > EXTERNAL_MAX || HIDDEN_OR_SPACE.test(href)) {
    return { ok: false, problem: 'not-allowed' };
  }
  if (!href.toLowerCase().startsWith('https://')) return { ok: false, problem: 'not-allowed' };
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { ok: false, problem: 'not-allowed' };
  }
  const host = url.hostname;
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    !host.includes('.') ||
    host.startsWith('.') ||
    host.endsWith('.')
  ) {
    return { ok: false, problem: 'not-allowed' };
  }
  return { ok: true, href, link: { kind: 'external', href, host } };
}

/** The link dialog's and the save's refusal words. */
export const CONTENT_LINK_WORDS: Record<ContentLinkProblem, (href: string) => string> = {
  ...SITE_LINK_WORDS,
  'not-allowed': () =>
    'Links must be a page on this site, starting with /, or a secure website starting with https://.',
  'not-site-path': () =>
    'Links must be a page on this site, starting with /, or a secure website starting with https://.',
  'post-slug-invalid': () =>
    'Post addresses use lowercase letters, numbers and hyphens, like /blog/thai-curries.',
  'anchor-invalid': () =>
    'Section links use lowercase letters, numbers and hyphens, like /faq#allergies.',
};

/** "/blog/pho-102 isn't a post." */
export const postNotFoundWords = (href: string) => `${href} isn't a post.`;
