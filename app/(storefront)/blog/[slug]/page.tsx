import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { cache } from 'react';
import { getPublicPost } from '@/server/modules/blog/public';
import { postDate, PostCover, tagHref } from '@/components/blog/post-card';
import { TagBadge } from '@/components/blog/tag-badge';
import { CreditLine } from '@/components/content/credit-line';
import { RichText } from '@/components/content/rich-text';
import { PageContainer } from '@/components/layout/page-container';
import { JsonLd } from '@/components/seo/json-ld';
import { blogPostingJsonLd } from '@/lib/content/json-ld';

type Props = { params: Promise<{ slug: string }> };

const site = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3456';

const load = cache((slug: string) => getPublicPost(slug));

const absolute = (src: string) => (src.startsWith('/') ? `${site}${src}` : src);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = await load((await params).slug);
  // Nothing of a post that isn't public reaches the page or its title (S7.4).
  if (!post) return { title: 'Post not found' };
  const url = `${site}/blog/${post.slug}`;
  const description = post.searchDescription ?? post.excerpt;
  const image = post.cover
    ? [{ url: absolute(post.cover.src), alt: post.cover.alt || undefined }]
    : undefined;
  return {
    title: post.searchTitle ?? post.title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: 'article',
      url,
      title: post.searchTitle ?? post.title,
      description,
      publishedTime: post.publicFrom,
      modifiedTime: post.editedAt,
      tags: post.tags.map((tag) => tag.name),
      ...(image ? { images: image } : {}),
    },
    twitter: { card: 'summary_large_image' },
  };
}

/** One post (F13 design 8.4, S3): the cover and its credit, the body drawn from data. */
export default async function BlogPostPage({ params }: Props) {
  const post = await load((await params).slug);
  if (!post) notFound();
  const url = `${site}/blog/${post.slug}`;
  const updated = Date.parse(post.editedAt) - Date.parse(post.publicFrom) > 24 * 60 * 60_000;
  return (
    <article className="pt-8 pb-15 md:pt-14 md:pb-20">
      <JsonLd
        data={blogPostingJsonLd({
          url,
          headline: post.title,
          description: post.searchDescription ?? post.excerpt,
          image: post.cover ? absolute(post.cover.src) : null,
          datePublished: post.publicFrom,
          dateModified: post.editedAt,
        })}
      />
      <PageContainer>
        <div className="mx-auto max-w-[880px]">
          <Link
            href="/blog"
            className="inline-flex min-h-11 items-center gap-2 text-body-5 font-medium text-neutral-3 hover:text-neutral-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          >
            <ArrowLeft className="size-4" aria-hidden />
            All posts
          </Link>
          <header className="mt-4 flex flex-col gap-4">
            {post.tags.length ? (
              <ul className="flex flex-wrap gap-2" aria-label="Tags">
                {post.tags.map((tag) => (
                  <li key={tag.id}>
                    <TagBadge name={tag.name} color={tag.color} href={tagHref(tag.slug)} />
                  </li>
                ))}
              </ul>
            ) : null}
            <h1 className="font-heading text-h4 leading-tight text-neutral-2 md:text-h2">
              {post.title}
            </h1>
            <p className="text-body-5 text-muted-foreground">
              <time dateTime={post.publicFrom}>{postDate(post.publicFrom)}</time>
              <span aria-hidden> · </span>
              {post.minutes} min read
              {updated ? (
                <>
                  <span aria-hidden> · </span>
                  Updated <time dateTime={post.editedAt}>{postDate(post.editedAt)}</time>
                </>
              ) : null}
            </p>
            {post.excerpt ? (
              <p className="text-body-3 text-neutral-3 md:text-body-2">{post.excerpt}</p>
            ) : null}
          </header>
          {post.cover ? (
            <figure className="mt-8 md:mt-10">
              <PostCover
                cover={post.cover}
                preload
                sizes="(min-width: 1024px) 880px, calc(100vw - 48px)"
              />
              {post.credit ? (
                <figcaption className="mt-3 text-caption text-muted-foreground">
                  <CreditLine line={post.credit} />
                </figcaption>
              ) : null}
            </figure>
          ) : null}
          <div className="mx-auto mt-10 max-w-[720px] md:mt-12">
            <RichText blocks={post.blocks} />
          </div>
        </div>
      </PageContainer>
    </article>
  );
}
