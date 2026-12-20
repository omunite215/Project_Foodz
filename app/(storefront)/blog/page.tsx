import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { listPublic } from '@/server/modules/blog/public';
import { BlogList, TagChips } from '@/components/blog/blog-list';
import { PageContainer } from '@/components/layout/page-container';
import { sharingImages } from '@/lib/sharing';
import { loadSiteTexts } from '@/lib/storefront-data';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const site = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3456';

/** `?page=2`; anything else is the first page. */
function pageOf(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const page = Number(value);
  return Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1;
}

const load = cache((page: number) => listPublic({ page }));

export async function generateMetadata({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<Metadata> {
  const page = pageOf((await searchParams).page);
  const path = page > 1 ? `/blog?page=${page}` : '/blog';
  const texts = await loadSiteTexts();
  return {
    title: page > 1 ? `Blog, page ${page}` : 'Blog',
    description: 'Recipes, guides and notes from the Foodz kitchen.',
    alternates: { canonical: `${site}${path}` },
    openGraph: {
      type: 'website',
      title: 'The Foodz blog',
      url: `${site}${path}`,
      images: sharingImages(texts?.picture),
    },
  };
}

/** The blog (F13 design 8.1, S1): the featured post, then the newest, six a page. */
export default async function BlogPage({ searchParams }: { searchParams: SearchParams }) {
  const page = pageOf((await searchParams).page);
  const data = await load(page);
  if (!data) notFound();
  return (
    <PageContainer className="pt-10 pb-15 md:pt-20 md:pb-20">
      <section className="mx-auto flex max-w-[770px] flex-col items-center gap-3 text-center">
        <h1 className="font-heading text-h4 leading-tight text-neutral-2 md:text-h2">Our blog</h1>
        <p className="text-body-4 text-muted-foreground md:text-body-1 xl:text-neutral-3">
          Best cooks and best delivery people at your service. Recipes, guides and notes from the
          kitchen.
        </p>
      </section>
      <div className="mt-10 md:mt-12">
        <TagChips page={data} />
      </div>
      <BlogList
        page={data}
        emptyTitle="No posts yet"
        hrefFor={(target) => (target > 1 ? `/blog?page=${target}` : '/blog')}
      />
    </PageContainer>
  );
}
