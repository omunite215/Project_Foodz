import 'server-only';
import { readingMinutes } from '@/lib/content/document';
import { linkedPostSlugs, storefrontResolver, toRenderBlocks } from '@/lib/content/render';
import { creditLineOf } from '@/lib/photo-credit';
import { runAs } from '@/server/db/context';
import { logger } from '@/server/logger';
import { publicUrl } from '@/server/storage/s3';
import * as repo from './repo';
import {
  PUBLIC_PAGE_SIZE,
  type PublicCover,
  type PublicPage,
  type PublicPost,
  type PublicPostCard,
  type PublicTag,
  type TagOption,
} from './schema';

export type { PublicCover, PublicPage, PublicPost, PublicPostCard, PublicTag } from './schema';
import { storedCreditOf } from './rules';

/*
 * What visitors read (F13 brief §5 `public.ts`, S1–S3, S7): only the `blog_public_posts` and
 * `blog_public_tags` views, as the anonymous visitor, so no draft, scheduled-before-its-time,
 * unpublished or deleted post and no staff column can reach a page.
 */

const anonymous = { kind: 'anonymous' } as const;

function coverOf(row: repo.PublicPostRecord): PublicCover | null {
  const alt = row.cover_decorative ? '' : (row.cover_alt ?? '');
  if (row.cover_upload_key) {
    return {
      src: publicUrl(row.cover_upload_key),
      width: row.cover_width ?? 1200,
      height: row.cover_height ?? 600,
      alt,
      remote: true,
    };
  }
  if (row.cover_key) return { src: row.cover_key, width: 1272, height: 636, alt, remote: false };
  return null;
}

function cardOf(row: repo.PublicPostRecord, tags: ReadonlyMap<string, TagOption>): PublicPostCard {
  return {
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt ?? '',
    cover: coverOf(row),
    publicFrom: row.public_from.toISOString(),
    editedAt: row.edited_at.toISOString(),
    featured: row.featured,
    tags: row.tag_ids.flatMap((id) => {
      const tag = tags.get(id);
      return tag ? [tag] : [];
    }),
    minutes: readingMinutes(row.word_count),
  };
}

const tagMap = (tags: readonly PublicTag[]) =>
  new Map<string, TagOption>(tags.map((tag) => [tag.id, tag]));

export async function listPublicTags(): Promise<PublicTag[]> {
  const rows = await runAs(anonymous, (ctx) => repo.publicTags(ctx));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    color: row.color,
    postCount: row.post_count,
  }));
}

/** A page of public posts (6 a page, the featured post first), optionally for one tag. */
export async function listPublic(input: {
  page: number;
  tag?: string | null;
}): Promise<PublicPage | null> {
  const page = Math.max(1, Math.floor(input.page));
  const tags = await listPublicTags();
  const tag = input.tag ? (tags.find((row) => row.slug === input.tag) ?? null) : null;
  if (input.tag && !tag) return null;
  const { rows, total } = await runAs(anonymous, (ctx) =>
    repo.publicPostsPage(ctx, {
      tag: tag?.id ?? null,
      limit: PUBLIC_PAGE_SIZE,
      offset: (page - 1) * PUBLIC_PAGE_SIZE,
    }),
  );
  const pageCount = Math.max(1, Math.ceil(total / PUBLIC_PAGE_SIZE));
  if (page > pageCount && page > 1) return null;
  const byId = tagMap(tags);
  return { posts: rows.map((row) => cardOf(row, byId)), total, page, pageCount, tags, tag };
}

/** One public post with its body drawn as data, or null (a 404 that says nothing about it). */
export async function getPublicPost(slug: string): Promise<PublicPost | null> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 80) return null;
  const found = await runAs(anonymous, async (ctx) => {
    const row = await repo.publicPostBySlug(ctx, slug);
    if (!row) return null;
    const linked = await repo.publicSlugsIn(ctx, linkedPostSlugs(row.content));
    return { row, linked };
  });
  if (!found) return null;
  const { row, linked } = found;
  const tags = await listPublicTags();
  const blocks = toRenderBlocks(row.content, storefrontResolver(linked), (part) =>
    logger.warn({ postId: row.id, part: part.kind }, 'blog post part not drawn'),
  );
  const credit = row.cover_upload_key
    ? creditLineOf(
        storedCreditOf({
          source: row.credit_source,
          author: row.credit_author,
          authorUrl: row.credit_author_url,
          originalUrl: row.credit_original_url,
          title: row.credit_title,
          license: row.credit_license,
        }),
        'cropped',
        (field) => logger.warn({ postId: row.id, field }, 'blog cover credit link dropped'),
      )
    : null;
  return {
    ...cardOf(row, tagMap(tags)),
    blocks,
    credit,
    searchTitle: row.search_title,
    searchDescription: row.search_description,
  };
}

/** Public addresses for the sitemap, newest first. */
export async function publicSlugs(): Promise<{ slug: string; editedAt: Date }[]> {
  const rows = await runAs(anonymous, (ctx) => repo.allPublicSlugs(ctx));
  return rows.map((row) => ({ slug: row.slug, editedAt: row.edited_at }));
}
