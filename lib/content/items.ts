import { z } from 'zod';

/*
 * Site content's items (F15 C §1.1): six pages and two site texts, fixed. A slug enters a
 * service only through `itemSlug`; nothing creates, renames or deletes an item, and the database
 * refuses any slug outside these eight. Pure, so the staff screens and the server agree.
 */

export const PAGE_SLUGS = [
  'terms',
  'privacy',
  'refund-policy',
  'faq',
  'about',
  'partner-terms',
] as const;
export const SITE_TEXT_SLUGS = ['contact-and-footer', 'search-and-sharing'] as const;
export const ITEM_SLUGS = [...PAGE_SLUGS, ...SITE_TEXT_SLUGS] as const;
export const LEGAL_SLUGS = ['terms', 'privacy', 'partner-terms'] as const;

export const itemSlug = z.enum(ITEM_SLUGS);
export const pageSlug = z.enum(PAGE_SLUGS);
export const legalSlugSchema = z.enum(LEGAL_SLUGS);

export type ItemSlug = (typeof ITEM_SLUGS)[number];
export type PageSlug = (typeof PAGE_SLUGS)[number];
export type SiteTextSlug = (typeof SITE_TEXT_SLUGS)[number];
export type LegalSlug = (typeof LEGAL_SLUGS)[number];
export type ItemKind = 'PAGE' | 'SITE_TEXT';

export interface ItemInfo {
  slug: ItemSlug;
  kind: ItemKind;
  /** The fixed name staff see (site texts) or the page's default title. */
  name: string;
  /** Where customers see it. */
  path: string;
  legal: boolean;
  /** Shown to search engines. */
  indexable: boolean;
  /** The public page says "Version N · Last updated …" (legal), "Last updated …" or nothing. */
  versionLine: 'version' | 'updated' | 'none';
  adminPath: string;
}

const page = (
  slug: PageSlug,
  name: string,
  path: string,
  versionLine: ItemInfo['versionLine'],
): ItemInfo => ({
  slug,
  kind: 'PAGE',
  name,
  path,
  legal: (LEGAL_SLUGS as readonly string[]).includes(slug),
  indexable: slug !== 'partner-terms',
  versionLine,
  adminPath: `/admin/content/pages/${slug}`,
});

export const ITEMS: Record<ItemSlug, ItemInfo> = {
  terms: page('terms', 'Terms and Conditions', '/terms', 'version'),
  privacy: page('privacy', 'Privacy Policy', '/privacy', 'version'),
  'refund-policy': page('refund-policy', 'Refund policy', '/refund-policy', 'updated'),
  faq: page('faq', 'FAQ', '/faq', 'updated'),
  about: page('about', 'About Foodz', '/about', 'none'),
  'partner-terms': page('partner-terms', 'Partner Terms', '/partner/terms', 'version'),
  'contact-and-footer': {
    slug: 'contact-and-footer',
    kind: 'SITE_TEXT',
    name: 'Contact and footer',
    path: '/contact',
    legal: false,
    indexable: false,
    versionLine: 'none',
    adminPath: '/admin/content/contact',
  },
  'search-and-sharing': {
    slug: 'search-and-sharing',
    kind: 'SITE_TEXT',
    name: 'Search and sharing',
    path: '/',
    legal: false,
    indexable: false,
    versionLine: 'none',
    adminPath: '/admin/content/search',
  },
};

export const isItemSlug = (value: string): value is ItemSlug =>
  (ITEM_SLUGS as readonly string[]).includes(value);
export const isPageSlug = (value: string): value is PageSlug =>
  (PAGE_SLUGS as readonly string[]).includes(value);
export const isLegalSlug = (value: string): value is LegalSlug =>
  (LEGAL_SLUGS as readonly string[]).includes(value);

// ------------------------------------------------------------------ states (C §1.2)

export type ItemState = 'missing' | 'same' | 'changes' | 'hidden-demo';

/**
 * The list's chip for one item. The demo admin never reads a working copy, only that one waits
 * ("hidden-demo").
 */
export function itemState(
  row: { hasLive: boolean; hasChanges: boolean },
  viewer: { isDemo: boolean },
): ItemState {
  if (!row.hasLive) return 'missing';
  if (!row.hasChanges) return 'same';
  return viewer.isDemo ? 'hidden-demo' : 'changes';
}

export const ITEM_STATE_WORDS: Record<ItemState, string> = {
  missing: 'Not set up yet',
  same: 'Published',
  changes: 'Changes not published',
  'hidden-demo': 'Changes not published yet · not shown in the demo',
};

/** Old and common addresses of the pages (C §8.5): permanent redirects, never in the sitemap. */
export const PAGE_ALIASES: readonly { source: string; destination: string }[] = [
  { source: '/terms-and-conditions', destination: '/terms' },
  { source: '/terms-of-service', destination: '/terms' },
  { source: '/tos', destination: '/terms' },
  { source: '/privacy-policy', destination: '/privacy' },
  { source: '/refunds', destination: '/refund-policy' },
  { source: '/refund', destination: '/refund-policy' },
  { source: '/faqs', destination: '/faq' },
  { source: '/help', destination: '/faq' },
  { source: '/about-us', destination: '/about' },
];

/** The pages' own addresses: a capitalised one is sent to its lowercase form (C §8.5). */
export const LOWERCASE_PATHS: ReadonlySet<string> = new Set([
  '/terms',
  '/privacy',
  '/refund-policy',
  '/faq',
  '/about',
  '/partner/terms',
  '/partner/privacy',
]);
