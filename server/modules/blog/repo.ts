import 'server-only';
import { Prisma } from '@/server/db/generated/client';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';

/*
 * Blog data access (F13 brief §4). Staff read and write `blog_posts`, `blog_post_tags` and `tags`
 * as themselves under row-level security (the write policies admit CONTENT_EDITOR, a real ADMIN
 * and the platform only); visitors read the `blog_public_*` views. Explicit fields everywhere.
 */

export const postFields = {
  id: true,
  slug: true,
  title: true,
  excerpt: true,
  content: true,
  wordCount: true,
  coverKey: true,
  coverUploadId: true,
  coverAlt: true,
  coverDecorative: true,
  creditSource: true,
  creditAuthor: true,
  creditAuthorUrl: true,
  creditOriginalUrl: true,
  creditTitle: true,
  creditLicense: true,
  searchTitle: true,
  searchDescription: true,
  featured: true,
  authorId: true,
  firstPublishedAt: true,
  scheduledFor: true,
  scheduledById: true,
  unpublishedAt: true,
  unpublishedReason: true,
  deletedAt: true,
  updatedById: true,
  editedAt: true,
  version: true,
  lastSaveKey: true,
  createdKey: true,
  auditedAt: true,
  coverUpload: {
    select: { id: true, key: true, status: true, width: true, height: true },
  },
  tags: {
    select: { position: true, tag: { select: { id: true, name: true, slug: true, color: true } } },
    orderBy: { position: 'asc' },
  },
} satisfies Prisma.BlogPostSelect;

export type PostRecord = Prisma.BlogPostGetPayload<{ select: typeof postFields }>;

export function findPost(ctx: DbContext, id: string) {
  return db(ctx).blogPost.findUnique({ where: { id }, select: postFields });
}

/** Locks the post's row for this transaction, so two writes to it run one after the other. */
export async function lockPost(ctx: DbContext, id: string) {
  await db(ctx).$queryRaw`SELECT id FROM blog_posts WHERE id = ${id}::uuid FOR UPDATE`;
}

/** Same-title publishes run one at a time (§3.3). */
export async function lockNames(ctx: DbContext) {
  await db(ctx).$executeRaw`SELECT pg_advisory_xact_lock(hashtext('blog:names'))`;
}

// ------------------------------------------------------------------ the list

const NOW = (now: Date) => Prisma.sql`${now}::timestamp(3)`;

/** The SQL twin of `rules.stateOf`, for the tabs. */
function stateWhere(tab: string, now: Date): Prisma.Sql {
  const at = NOW(now);
  switch (tab) {
    case 'deleted':
      return Prisma.sql`deleted_at IS NOT NULL`;
    case 'unpublished':
      return Prisma.sql`deleted_at IS NULL AND unpublished_at IS NOT NULL`;
    case 'scheduled':
      return Prisma.sql`deleted_at IS NULL AND unpublished_at IS NULL AND scheduled_for > ${at}`;
    case 'published':
      return Prisma.sql`deleted_at IS NULL AND unpublished_at IS NULL
        AND (first_published_at IS NOT NULL OR scheduled_for <= ${at})`;
    case 'draft':
      return Prisma.sql`deleted_at IS NULL AND unpublished_at IS NULL
        AND first_published_at IS NULL AND scheduled_for IS NULL`;
    default:
      return Prisma.sql`deleted_at IS NULL`;
  }
}

export async function countByTab(ctx: DbContext, now: Date) {
  const at = NOW(now);
  const rows = await db(ctx).$queryRaw<
    {
      all: number;
      draft: number;
      scheduled: number;
      published: number;
      unpublished: number;
      deleted: number;
    }[]
  >`
    SELECT
      count(*) FILTER (WHERE deleted_at IS NULL)::int AS "all",
      count(*) FILTER (WHERE deleted_at IS NULL AND unpublished_at IS NULL
        AND first_published_at IS NULL AND scheduled_for IS NULL)::int AS draft,
      count(*) FILTER (WHERE deleted_at IS NULL AND unpublished_at IS NULL
        AND scheduled_for > ${at})::int AS scheduled,
      count(*) FILTER (WHERE deleted_at IS NULL AND unpublished_at IS NULL
        AND (first_published_at IS NOT NULL OR scheduled_for <= ${at}))::int AS published,
      count(*) FILTER (WHERE deleted_at IS NULL AND unpublished_at IS NOT NULL)::int AS unpublished,
      count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS deleted
    FROM blog_posts`;
  return rows[0] ?? { all: 0, draft: 0, scheduled: 0, published: 0, unpublished: 0, deleted: 0 };
}

export async function listPostIds(
  ctx: DbContext,
  query: { tab: string; q: string; tag: string | null; page: number; pageSize: number },
  now: Date,
) {
  const filters: Prisma.Sql[] = [stateWhere(query.tab, now)];
  if (query.q) {
    const like = `%${query.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    filters.push(
      Prisma.sql`lower(foodz_unaccent(coalesce(title, ''))) LIKE lower(foodz_unaccent(${like}))`,
    );
  }
  if (query.tag) {
    filters.push(
      Prisma.sql`EXISTS (SELECT 1 FROM blog_post_tags bt WHERE bt.post_id = blog_posts.id AND bt.tag_id = ${query.tag}::uuid)`,
    );
  }
  const where = Prisma.join(filters, ' AND ');
  // One query at a time on the transaction.
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM blog_posts WHERE ${where}
    ORDER BY edited_at DESC, id DESC
    LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
  const totals = await db(ctx).$queryRaw<
    { n: number }[]
  >`SELECT count(*)::int AS n FROM blog_posts WHERE ${where}`;
  return { ids: rows.map((row) => row.id), total: totals[0]?.n ?? 0 };
}

export function findPosts(ctx: DbContext, ids: readonly string[]) {
  return db(ctx).blogPost.findMany({ where: { id: { in: [...ids] } }, select: postFields });
}

// ------------------------------------------------------------------ holders

/** Another post (not deleted) whose title reads the same without case or accents. */
/**
 * The post that holds this title ahead of `exceptId` (A147.1): one not deleted, with the same
 * title ignoring case and accents, that went public, or was made first while neither did. So of
 * two drafts with one title the older one may publish, and the newer one is told to change.
 */
export async function titleHolder(ctx: DbContext, title: string, exceptId: string | null) {
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT h.id::text AS id FROM blog_posts h
    WHERE h.deleted_at IS NULL AND h.title IS NOT NULL
      AND lower(foodz_unaccent(h.title)) = lower(foodz_unaccent(${title}))
      AND (${exceptId}::uuid IS NULL OR h.id <> ${exceptId}::uuid)
      AND (
        ${exceptId}::uuid IS NULL
        OR h.first_published_at IS NOT NULL
        OR NOT EXISTS (
          SELECT 1 FROM blog_posts s
          WHERE s.id = ${exceptId}::uuid
            AND (s.first_published_at IS NOT NULL OR (s.created_at, s.id) < (h.created_at, h.id))))
    ORDER BY h.first_published_at NULLS LAST, h.created_at
    LIMIT 1`;
  const id = rows[0]?.id;
  return id ? findPost(ctx, id) : null;
}

export function slugHolder(ctx: DbContext, slug: string, exceptId: string | null) {
  return db(ctx).blogPost.findFirst({
    where: { slug, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    select: { id: true, title: true, deletedAt: true },
  });
}

export async function slugsLike(ctx: DbContext, base: string) {
  const rows = await db(ctx).blogPost.findMany({
    where: { slug: { startsWith: base } },
    select: { slug: true },
  });
  return new Set(rows.flatMap((row) => (row.slug ? [row.slug] : [])));
}

// ------------------------------------------------------------------ uploads

export function findUpload(ctx: DbContext, id: string) {
  return db(ctx).upload.findUnique({
    where: { id },
    select: {
      id: true,
      ownerId: true,
      purpose: true,
      bucket: true,
      status: true,
      key: true,
      width: true,
      height: true,
      createdAt: true,
      blogCovers: { select: { id: true } },
    },
  });
}

// ------------------------------------------------------------------ writes

export function createPost(ctx: DbContext, data: Prisma.BlogPostUncheckedCreateInput) {
  return db(ctx).blogPost.create({ data, select: { id: true } });
}

/** Writes the post when it still has `expectedVersion`; 0 rows means someone saved first. */
export async function updatePost(
  ctx: DbContext,
  id: string,
  expectedVersion: number,
  data: Prisma.BlogPostUncheckedUpdateManyInput,
) {
  const { count } = await db(ctx).blogPost.updateMany({
    where: { id, version: expectedVersion },
    data: { ...data, version: { increment: 1 } },
  });
  return count === 1;
}

/** When the post's edits were last audited; bookkeeping, so the version stays. */
export async function markAudited(ctx: DbContext, id: string, at: Date) {
  await db(ctx).blogPost.update({ where: { id }, data: { auditedAt: at }, select: { id: true } });
}

export async function setPostTags(ctx: DbContext, postId: string, tagIds: readonly string[]) {
  await db(ctx).blogPostTag.deleteMany({ where: { postId } });
  if (tagIds.length === 0) return;
  await db(ctx).blogPostTag.createMany({
    data: tagIds.map((tagId, index) => ({ postId, tagId, position: index + 1 })),
  });
}

export async function clearFeatured(ctx: DbContext, exceptId: string) {
  await db(ctx).blogPost.updateMany({
    where: { featured: true, NOT: { id: exceptId } },
    data: { featured: false },
  });
}

// ------------------------------------------------------------------ tags

const tagFields = { id: true, name: true, slug: true, color: true } as const;

export function listTags(ctx: DbContext) {
  return db(ctx).tag.findMany({ select: tagFields, orderBy: { name: 'asc' } });
}

export function findTags(ctx: DbContext, ids: readonly string[]) {
  return db(ctx).tag.findMany({ where: { id: { in: [...ids] } }, select: tagFields });
}

export function findTag(ctx: DbContext, id: string) {
  return db(ctx).tag.findUnique({ where: { id }, select: tagFields });
}

export async function tagNameHolder(ctx: DbContext, name: string, exceptId: string | null) {
  const rows = await db(ctx).$queryRaw<{ id: string; name: string }[]>`
    SELECT id::text AS id, name FROM tags
    WHERE lower(name) = lower(${name}) AND (${exceptId}::uuid IS NULL OR id <> ${exceptId}::uuid)
    LIMIT 1`;
  return rows[0] ?? null;
}

export function countTags(ctx: DbContext) {
  return db(ctx).tag.count();
}

export async function tagSlugsLike(ctx: DbContext, base: string) {
  const rows = await db(ctx).tag.findMany({
    where: { slug: { startsWith: base } },
    select: { slug: true },
  });
  return new Set(rows.map((row) => row.slug));
}

export function createTag(ctx: DbContext, data: { name: string; slug: string; color: number }) {
  return db(ctx).tag.create({ data, select: tagFields });
}

export function updateTag(ctx: DbContext, id: string, data: { name: string; color: number }) {
  return db(ctx).tag.update({ where: { id }, data, select: tagFields });
}

/** Each tag's posts: the ones readers see now and the rest (not deleted). */
export async function tagUsage(ctx: DbContext, now: Date) {
  const at = NOW(now);
  return db(ctx).$queryRaw<{ tag_id: string; public_posts: number; other_posts: number }[]>`
    SELECT bt.tag_id::text AS tag_id,
      count(*) FILTER (WHERE p.unpublished_at IS NULL
        AND (p.first_published_at IS NOT NULL OR p.scheduled_for <= ${at}))::int AS public_posts,
      count(*) FILTER (WHERE NOT (p.unpublished_at IS NULL
        AND (p.first_published_at IS NOT NULL OR p.scheduled_for <= ${at})))::int AS other_posts
    FROM blog_post_tags bt JOIN blog_posts p ON p.id = bt.post_id
    WHERE p.deleted_at IS NULL
    GROUP BY bt.tag_id`;
}

/** A public or scheduled post this tag is the only tag of (TAG_LAST_ON_POST). */
export async function postLeftWithoutTags(ctx: DbContext, tagId: string) {
  const rows = await db(ctx).$queryRaw<{ id: string; title: string | null }[]>`
    SELECT p.id::text AS id, p.title FROM blog_posts p
    JOIN blog_post_tags bt ON bt.post_id = p.id AND bt.tag_id = ${tagId}::uuid
    WHERE p.deleted_at IS NULL AND p.unpublished_at IS NULL
      AND (p.first_published_at IS NOT NULL OR p.scheduled_for IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM blog_post_tags o WHERE o.post_id = p.id AND o.tag_id <> ${tagId}::uuid)
    ORDER BY p.first_published_at NULLS LAST
    LIMIT 1`;
  return rows[0] ?? null;
}

export async function deleteTag(ctx: DbContext, id: string) {
  await db(ctx).blogPostTag.deleteMany({ where: { tagId: id } });
  await db(ctx).tag.delete({ where: { id } });
}

// ------------------------------------------------------------------ names

/** Staff names through F12's definer (masked for the demo admin). */
export async function staffNames(ctx: DbContext, ids: readonly (string | null)[]) {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map<string, string>();
  const rows = await db(ctx).$queryRaw<{ id: string; name: string }[]>`
    SELECT id::text AS id, name FROM app_staff_names(${unique}::uuid[])`;
  return new Map(rows.map((row) => [row.id, row.name]));
}

// ------------------------------------------------------------------ the public views

export interface PublicPostRecord {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  content: unknown;
  word_count: number;
  cover_upload_key: string | null;
  cover_width: number | null;
  cover_height: number | null;
  cover_key: string | null;
  cover_alt: string | null;
  cover_decorative: boolean;
  credit_source: string | null;
  credit_author: string | null;
  credit_author_url: string | null;
  credit_original_url: string | null;
  credit_title: string | null;
  credit_license: string | null;
  search_title: string | null;
  search_description: string | null;
  public_from: Date;
  edited_at: Date;
  featured: boolean;
  tag_ids: string[];
}

const PUBLIC_COLUMNS = Prisma.sql`id::text AS id, slug, title, excerpt, content, word_count,
  cover_upload_key, cover_width, cover_height, cover_key, cover_alt, cover_decorative,
  credit_source, credit_author, credit_author_url, credit_original_url, credit_title,
  credit_license, search_title, search_description, public_from, edited_at, featured,
  tag_ids::text[] AS tag_ids`;

export async function publicPostsPage(
  ctx: DbContext,
  query: { tag: string | null; limit: number; offset: number },
) {
  const where = query.tag ? Prisma.sql`WHERE ${query.tag}::uuid = ANY (tag_ids)` : Prisma.empty;
  const rows = await db(ctx).$queryRaw<PublicPostRecord[]>`
    SELECT ${PUBLIC_COLUMNS} FROM blog_public_posts ${where}
    ORDER BY featured DESC, public_from DESC, id DESC
    LIMIT ${query.limit} OFFSET ${query.offset}`;
  const totals = await db(ctx).$queryRaw<
    { n: number }[]
  >`SELECT count(*)::int AS n FROM blog_public_posts ${where}`;
  return { rows, total: totals[0]?.n ?? 0 };
}

export async function publicPostBySlug(ctx: DbContext, slug: string) {
  const rows = await db(ctx).$queryRaw<PublicPostRecord[]>`
    SELECT ${PUBLIC_COLUMNS} FROM blog_public_posts WHERE slug = ${slug} LIMIT 1`;
  return rows[0] ?? null;
}

export async function publicSlugsIn(ctx: DbContext, slugs: readonly string[]) {
  if (slugs.length === 0) return new Set<string>();
  const rows = await db(ctx).$queryRaw<{ slug: string }[]>`
    SELECT slug FROM blog_public_posts WHERE slug = ANY (${[...slugs]}::text[])`;
  return new Set(rows.map((row) => row.slug));
}

export function allPublicSlugs(ctx: DbContext) {
  return db(ctx).$queryRaw<{ slug: string; edited_at: Date }[]>`
    SELECT slug, edited_at FROM blog_public_posts ORDER BY public_from DESC`;
}

export function publicTags(ctx: DbContext) {
  return db(ctx).$queryRaw<
    { id: string; name: string; slug: string; color: number; post_count: number }[]
  >`SELECT id::text AS id, name, slug, color, post_count FROM blog_public_tags ORDER BY name`;
}
