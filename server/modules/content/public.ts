import 'server-only';
import { headingsOf, withHeadingIds } from '@/lib/content/anchors';
import { faqStructure } from '@/lib/content/faq';
import { type PageSlug, pageSlug } from '@/lib/content/items';
import { linkedPostSlugs, storefrontResolver, toRenderBlocks } from '@/lib/content/render';
import { searchValues } from '@/lib/content/site-texts';
import { runAs } from '@/server/db/context';
import { AppError } from '@/server/errors';
import { logger } from '@/server/logger';
import { publicSlugs } from '@/server/modules/blog/public';
import { publicUrl } from '@/server/storage/s3';
import * as repo from './repo';
import {
  type LegalPage,
  legalSlugSchema,
  type PublicPage,
  type SiteTexts,
  toContentBlocks,
} from './schema';

// Anonymous reads go through the public views only (C §9): no staff module is imported here, so
// sign-up (server/auth) can read the Terms version without a cycle.

const anonymous = { kind: 'anonymous' } as const;

/** The published Terms, Privacy Policy or Partner Terms as plain blocks (the partner app). */
export async function getLegalPage(slug: string): Promise<LegalPage | null> {
  const parsed = legalSlugSchema.safeParse(slug);
  if (!parsed.success) return null;
  const page = await runAs(anonymous, (ctx) => repo.findPublicItem(ctx, parsed.data));
  if (!page) return null;
  return {
    slug: parsed.data,
    title: page.title,
    version: page.version,
    publishedAt: page.published_at.toISOString(),
    blocks: toContentBlocks(page.content),
  };
}

/** The Terms version a new account accepts by signing up. */
export async function currentTermsVersion(): Promise<number | null> {
  return runAs(anonymous, (ctx) => repo.findPublishedVersion(ctx, 'terms'));
}

/**
 * A live page for the storefront (C §8.1): its blocks with heading ids, its headings for "On this
 * page" and, for the FAQ, its questions. Null when the page has no live version; a database
 * error is `CONTENT_UNAVAILABLE`.
 */
export async function getPublicPage(slug: PageSlug): Promise<PublicPage | null> {
  const parsed = pageSlug.parse(slug);
  let row: repo.PublicItemRow | null;
  try {
    row = await runAs(anonymous, (ctx) => repo.findPublicItem(ctx, parsed));
  } catch (error) {
    logger.error({ err: error, slug: parsed }, 'content page unavailable');
    throw new AppError('CONTENT_UNAVAILABLE', "We couldn't load this page.", 503);
  }
  if (!row) return null;
  const linked = linkedPostSlugs(row.content);
  const live = linked.length
    ? new Set((await publicSlugs().catch(() => [])).map((post) => post.slug))
    : new Set<string>();
  const blocks = withHeadingIds(
    toRenderBlocks(row.content, storefrontResolver(live), (part) =>
      logger.warn({ slug: parsed, ...part }, 'content page part dropped'),
    ),
  );
  return {
    slug: parsed,
    title: row.title,
    version: row.version,
    publishedAt: row.published_at.toISOString(),
    firstPublishedAt: row.first_published_at.toISOString(),
    searchTitle: row.search_title,
    searchDescription: row.search_description,
    blocks,
    headings: headingsOf(row.content),
    faq: parsed === 'faq' ? faqStructure(row.content) : null,
  };
}

/** Search and sharing's live words and picture, for every page's metadata; null when unset. */
export async function getSiteTexts(): Promise<SiteTexts | null> {
  const row = await runAs(anonymous, (ctx) => repo.findPublicItem(ctx, 'search-and-sharing'));
  const parsed = searchValues.safeParse(row?.content);
  if (!parsed.success) return null;
  const { picture } = parsed.data;
  let shown: SiteTexts['picture'] = null;
  if (picture && picture.alt) {
    const upload = await runAs({ kind: 'system', reason: 'sharing picture' }, (ctx) =>
      repo.findSharingUpload(ctx, picture.uploadId),
    );
    if (upload?.status === 'READY') {
      shown = {
        url: publicUrl(upload.key),
        alt: picture.alt,
        width: upload.width ?? 1200,
        height: upload.height ?? 630,
      };
    }
  }
  return { homeTitle: parsed.data.homeTitle, description: parsed.data.description, picture: shown };
}

/** The live pages for the sitemap. */
export function listPublicPages() {
  return runAs(anonymous, (ctx) => repo.listPublicPages(ctx));
}
