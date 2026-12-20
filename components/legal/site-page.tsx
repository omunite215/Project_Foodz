import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { AppError } from '@/server/errors';
import { logger } from '@/server/logger';
import { getPublicPage } from '@/server/modules/content/public';
import { RichText } from '@/components/content/rich-text';
import { PageContainer } from '@/components/layout/page-container';
import { LegalUnavailable } from '@/components/legal/legal-unavailable';
import { FaqQuestionList, MoreHelp, OnThisPage, VersionLine } from '@/components/legal/page-parts';
import { ITEMS, type PageSlug } from '@/lib/content/items';
import { loadSignedIn, loadSiteTexts, loadStoreStatus } from '@/lib/storefront-data';

const site = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3456';
const DEFAULT_DESCRIPTION = 'Korean, Thai and Vietnamese food, delivered hot.';
const STORE_TIME_ZONE = 'America/New_York';

/** The live page once per request: shared by the page and its metadata. */
const loadPage = cache(async (slug: PageSlug) => {
  try {
    return { page: await getPublicPage(slug) };
  } catch (error) {
    if (!(error instanceof AppError)) logger.error({ err: error, slug }, 'site page failed');
    return { page: null, failed: true };
  }
});

const sharingImages = (picture: { url: string; alt: string; width: number; height: number }) => [
  { url: picture.url, alt: picture.alt, width: picture.width, height: picture.height },
];

/** A page's metadata (C §8.3): its search words or title, the site's sharing picture. */
export async function sitePageMetadata(slug: PageSlug): Promise<Metadata> {
  const item = ITEMS[slug];
  const [{ page }, texts] = await Promise.all([loadPage(slug), loadSiteTexts()]);
  const title = page?.searchTitle ?? page?.title ?? item.name;
  const description = page?.searchDescription ?? (texts?.description || DEFAULT_DESCRIPTION);
  const url = `${site}${item.path}`;
  const picture = texts?.picture ?? null;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: 'website',
      url,
      title,
      description,
      ...(picture ? { images: sharingImages(picture) } : {}),
    },
    twitter: { card: picture ? 'summary_large_image' : 'summary' },
    ...(item.indexable ? {} : { robots: { index: false, follow: false } }),
  };
}

/**
 * One of the five site pages (F15 design 8.1): the title, the version line, "On this page" or
 * the FAQ's questions, then the body through F13's renderer. Every answer shows; the FAQ ends
 * with "Didn't find your answer?".
 */
export async function SitePage({ slug }: { slug: PageSlug }) {
  const [{ page, failed }, status, session] = await Promise.all([
    loadPage(slug),
    loadStoreStatus(),
    loadSignedIn(),
  ]);
  if (failed) return <LegalUnavailable />;
  if (!page) notFound();
  const line = ITEMS[slug].versionLine;
  return (
    <PageContainer>
      <article className="mx-auto max-w-[662px] pt-10 pb-15 [overflow-wrap:anywhere] md:pt-15 md:pb-20">
        <h1
          tabIndex={-1}
          className="font-sans text-body-2 leading-tight font-medium text-neutral-2 md:text-h4 xl:text-h3"
        >
          {page.title}
        </h1>
        {line === 'none' ? null : (
          <VersionLine
            version={line === 'version' ? page.version : null}
            publishedAt={page.publishedAt}
            timeZone={status?.timeZone ?? STORE_TIME_ZONE}
          />
        )}
        {page.faq ? <FaqQuestionList faq={page.faq} /> : <OnThisPage headings={page.headings} />}
        <RichText blocks={page.blocks} className="mt-8" />
      </article>
      {slug === 'faq' ? <MoreHelp signedIn={Boolean(session?.user)} /> : null}
    </PageContainer>
  );
}
