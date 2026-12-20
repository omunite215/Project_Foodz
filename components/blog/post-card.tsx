import type { Route } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import type { PublicCover, PublicPostCard } from '@/server/modules/blog/schema';
import { isSitePath } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { TagBadge } from './tag-badge';

/*
 * The storefront's post card (F13 design 8, S1): the Figma blog card with a 2:1 cover, the date,
 * the title as the card's link, the excerpt and the tags. The featured post is the wide version.
 */

export const postDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'America/New_York',
  });

export function postHref(slug: string): Route {
  const href = `/blog/${encodeURIComponent(slug)}`;
  return isSitePath(href) ? href : '/blog';
}

export function tagHref(slug: string): Route {
  const href = `/blog/tag/${encodeURIComponent(slug)}`;
  return isSitePath(href) ? href : '/blog';
}

export function PostCover({
  cover,
  sizes,
  preload = false,
  className,
}: {
  cover: PublicCover | null;
  sizes: string;
  preload?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'relative aspect-[2/1] w-full overflow-hidden rounded-2xl bg-neutral-7',
        className,
      )}
    >
      {cover ? (
        <Image
          src={cover.src}
          alt={cover.alt}
          fill
          sizes={sizes}
          preload={preload}
          unoptimized={cover.remote}
          className="object-cover"
        />
      ) : (
        <Image
          src="/Blog/blog1.png"
          alt=""
          fill
          sizes={sizes}
          className="object-cover opacity-40 grayscale"
        />
      )}
    </div>
  );
}

export function PostCard({
  post,
  featured = false,
  headingLevel = 'h3',
}: {
  post: PublicPostCard;
  featured?: boolean;
  headingLevel?: 'h2' | 'h3';
}) {
  const Heading = headingLevel;
  return (
    <article
      className={cn(
        'group relative flex flex-col',
        featured &&
          'gap-6 md:grid md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] md:items-center md:gap-10',
      )}
    >
      <PostCover
        cover={post.cover}
        preload={featured}
        sizes={
          featured
            ? '(min-width: 1280px) 640px, (min-width: 768px) 55vw, 100vw'
            : '(min-width: 1280px) 400px, (min-width: 768px) 50vw, 100vw'
        }
        className="transition-transform duration-300 motion-safe:group-hover:scale-[1.01]"
      />
      <div className={cn('flex flex-col items-start', !featured && 'mt-5')}>
        <p className="text-caption font-medium text-muted-foreground">
          {featured ? <span className="text-brand-strong">Featured · </span> : null}
          <time dateTime={post.publicFrom}>{postDate(post.publicFrom)}</time>
          <span aria-hidden> · </span>
          <span>{post.minutes} min read</span>
        </p>
        <Heading
          className={cn(
            'mt-3 font-medium text-neutral-2',
            featured
              ? 'font-heading text-title-1 leading-tight md:text-h4'
              : 'text-title-2 leading-snug',
          )}
        >
          <Link
            href={postHref(post.slug)}
            className="after:absolute after:inset-0 after:rounded-2xl hover:text-neutral-1 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid"
          >
            {post.title}
          </Link>
        </Heading>
        {post.excerpt ? (
          <p className="mt-3 text-body-5 text-muted-foreground md:text-body-4">{post.excerpt}</p>
        ) : null}
        {post.tags.length ? (
          <ul className="relative z-10 mt-5 flex flex-wrap gap-2" aria-label="Tags">
            {post.tags.map((tag) => (
              <li key={tag.id}>
                <TagBadge name={tag.name} color={tag.color} href={tagHref(tag.slug)} />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </article>
  );
}

export function PostGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <ul aria-hidden className="grid gap-10 md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="space-y-4">
          <div className="aspect-[2/1] rounded-2xl bg-neutral-7 motion-safe:animate-skeleton" />
          <div className="h-4 w-28 rounded bg-neutral-7 motion-safe:animate-skeleton" />
          <div className="h-6 w-4/5 rounded bg-neutral-7 motion-safe:animate-skeleton" />
          <div className="h-4 w-full rounded bg-neutral-7 motion-safe:animate-skeleton" />
        </li>
      ))}
    </ul>
  );
}
