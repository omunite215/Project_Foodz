import type { Route } from 'next';
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PublicPage } from '@/server/modules/blog/schema';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { PostCard, tagHref } from './post-card';
import { tagStyle } from './tag-badge';

/*
 * The blog list (F13 design 8.1–8.3, S1, S2): the tag chips, the featured post on the first
 * page, then the grid, then the pager. The blog page and the tag pages share it.
 */

const CHIP =
  'inline-flex min-h-11 items-center rounded-full border px-4 text-body-5 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid';

export function TagChips({ page }: { page: PublicPage }) {
  if (page.tags.length === 0) return null;
  return (
    <nav aria-label="Blog tags">
      <ul className="flex flex-wrap gap-2">
        <li>
          <Link
            href="/blog"
            aria-current={page.tag ? undefined : 'page'}
            className={cn(
              CHIP,
              page.tag
                ? 'border-neutral-6 bg-white text-neutral-2 hover:border-neutral-4'
                : 'border-neutral-1 bg-neutral-1 text-white',
            )}
          >
            All posts
          </Link>
        </li>
        {page.tags.map((tag) => {
          const current = page.tag?.id === tag.id;
          return (
            <li key={tag.id}>
              <Link
                href={tagHref(tag.slug)}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  CHIP,
                  current
                    ? 'border-neutral-1 bg-neutral-1 text-white'
                    : cn(
                        'border-transparent text-neutral-1 hover:border-neutral-4',
                        tagStyle(tag.color),
                      ),
                )}
              >
                {tag.name}
                <span className="ml-1.5 text-caption tabular-nums opacity-70">
                  <span className="sr-only">, </span>
                  {tag.postCount}
                  <span className="sr-only"> {tag.postCount === 1 ? 'post' : 'posts'}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Pager({ page, hrefFor }: { page: PublicPage; hrefFor: (page: number) => Route }) {
  if (page.pageCount <= 1) return null;
  return (
    <nav aria-label="Pages" className="mt-12 flex items-center justify-between gap-3 md:mt-15">
      {page.page > 1 ? (
        <Button asChild variant="outline" size="touch" className="bg-white">
          <Link href={hrefFor(page.page - 1)} rel="prev">
            <ChevronLeft className="size-4" aria-hidden />
            Newer posts
          </Link>
        </Button>
      ) : (
        <span />
      )}
      <p className="text-body-5 text-neutral-3 tabular-nums">
        Page {page.page} of {page.pageCount}
      </p>
      {page.page < page.pageCount ? (
        <Button asChild variant="outline" size="touch" className="bg-white">
          <Link href={hrefFor(page.page + 1)} rel="next">
            Older posts
            <ChevronRight className="size-4" aria-hidden />
          </Link>
        </Button>
      ) : (
        <span />
      )}
    </nav>
  );
}

export function BlogList({
  page,
  hrefFor,
  emptyTitle,
}: {
  page: PublicPage;
  hrefFor: (page: number) => Route;
  emptyTitle: string;
}) {
  const [first, ...rest] = page.posts;
  const featured = page.page === 1 && !page.tag && first?.featured ? first : null;
  const grid = featured ? rest : page.posts;

  if (page.posts.length === 0) {
    return (
      <div className="mt-10 md:mt-15">
        <EmptyState
          illustration="eatingTogether"
          title={emptyTitle}
          description="The kitchen is writing. Until then, there's plenty to eat."
          action={
            <Button asChild size="touch">
              <Link href="/menu">See the menu</Link>
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <>
      {featured ? (
        <section aria-labelledby="featured-post" className="mt-10 md:mt-15">
          <h2 id="featured-post" className="sr-only">
            Featured post
          </h2>
          <PostCard post={featured} featured headingLevel="h3" />
        </section>
      ) : null}
      {grid.length ? (
        <section aria-labelledby="recent-posts" className="mt-12 md:mt-15">
          <h2 id="recent-posts" className="mb-6 text-body-2 text-neutral-3 md:text-body-1">
            {page.tag ? `Posts tagged ${page.tag.name}` : 'Recent blog posts'}
          </h2>
          <ul className="grid gap-x-8 gap-y-12 md:grid-cols-2 xl:grid-cols-3">
            {grid.map((post) => (
              <li key={post.slug}>
                <PostCard post={post} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Pager page={page} hrefFor={hrefFor} />
    </>
  );
}
