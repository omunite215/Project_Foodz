import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { cache } from 'react';
import { listPublic } from '@/server/modules/blog/public';
import { BlogList, TagChips } from '@/components/blog/blog-list';
import { tagHref } from '@/components/blog/post-card';
import { PageContainer } from '@/components/layout/page-container';
import { isSitePath } from '@/lib/navigation';
import { sharingImages } from '@/lib/sharing';
import { loadSiteTexts } from '@/lib/storefront-data';

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const site = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3456';
const TAG_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function pageOf(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const page = Number(value);
  return Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1;
}

const load = cache((slug: string, page: number) =>
  TAG_SLUG.test(slug) && slug.length <= 40 ? listPublic({ page, tag: slug }) : null,
);

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params;
  const page = pageOf((await searchParams).page);
  const [data, texts] = await Promise.all([load(slug, page), loadSiteTexts()]);
  if (!data?.tag) return { title: 'Page not found' };
  const path = `/blog/tag/${data.tag.slug}${page > 1 ? `?page=${page}` : ''}`;
  return {
    title: `${data.tag.name} posts${page > 1 ? `, page ${page}` : ''}`,
    description: `Posts from the Foodz kitchen tagged ${data.tag.name}.`,
    alternates: { canonical: `${site}${path}` },
    openGraph: {
      type: 'website',
      title: `${data.tag.name} posts`,
      url: `${site}${path}`,
      images: sharingImages(texts?.picture),
    },
  };
}

/** A tag's posts (F13 S2): only tags with a public post have a page. */
export default async function BlogTagPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const page = pageOf((await searchParams).page);
  const data = await load(slug, page);
  if (!data?.tag) notFound();
  const tag = data.tag;
  return (
    <PageContainer className="pt-10 pb-15 md:pt-20 md:pb-20">
      <Link
        href="/blog"
        className="inline-flex min-h-11 items-center gap-2 text-body-5 font-medium text-neutral-3 hover:text-neutral-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
      >
        <ArrowLeft className="size-4" aria-hidden />
        All posts
      </Link>
      <section className="mt-4 flex max-w-[770px] flex-col gap-3">
        <h1 className="font-heading text-h4 leading-tight text-neutral-2 md:text-h3">
          {tag.name} posts
        </h1>
        <p className="text-body-4 text-muted-foreground md:text-body-2">
          Posts from the Foodz kitchen tagged {tag.name}.
        </p>
      </section>
      <div className="mt-8 md:mt-10">
        <TagChips page={data} />
      </div>
      <BlogList
        page={data}
        emptyTitle={`No ${tag.name} posts yet`}
        hrefFor={(target) => {
          const href = target > 1 ? `${tagHref(tag.slug)}?page=${target}` : tagHref(tag.slug);
          return isSitePath(href) ? href : '/blog';
        }}
      />
    </PageContainer>
  );
}
