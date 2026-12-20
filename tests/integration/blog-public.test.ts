import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';

/*
 * What visitors read of the blog (F13 F6): a tag's posts six to a page, where the page past the
 * last and an unknown tag answer nothing (the pages turn that into a 404), only public posts
 * listed or opened, and a sitemap naming public posts and tags only. The posts are written
 * straight to the table, as the service leaves them.
 */

const publicReads = await import('@/server/modules/blog/public');
const { default: sitemap } = await import('@/app/sitemap');

const TAG = uuid().slice(-8);
const HOUR = 3_600_000;

let migrator: PrismaClient;
let authorId = '';
let tagId = '';
const created: string[] = [];
const publicSlugs: string[] = [];
const hiddenSlugs: string[] = [];
const tagSlug = `paging-${TAG}`;

async function post(name: string, data: Record<string, unknown>) {
  const slug = `pub-${name}-${TAG}`;
  const row = await migrator.blogPost.create({
    data: {
      authorId,
      title: `Public ${name} ${TAG}`,
      slug,
      excerpt: `The ${name} post of the public blog suite, long enough to count as one.`,
      ...data,
      tags: { create: [{ tagId, position: 1 }] },
    },
    select: { id: true },
  });
  created.push(row.id);
  return slug;
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  const id = uuid();
  await migrator.user.create({
    data: {
      id,
      name: `Writer ${id.slice(-6)}`,
      email: `content_editor-${id}@test.dev`,
      role: 'content_editor',
      twoFactorEnabled: true,
      emailVerified: true,
    },
  });
  authorId = id;
  tagId = (
    await migrator.tag.create({
      data: { name: `Paging ${TAG}`, slug: tagSlug, color: 3 },
      select: { id: true },
    })
  ).id;
  const now = Date.now();
  for (let index = 0; index < 8; index += 1) {
    publicSlugs.push(
      await post(`live${index}`, { firstPublishedAt: new Date(now - (index + 2) * HOUR) }),
    );
  }
  publicSlugs.push(
    await post('due', { scheduledFor: new Date(now - 60_000), scheduledById: authorId }),
  );
  hiddenSlugs.push(
    await post('draft', {}),
    await post('later', { scheduledFor: new Date(now + 24 * HOUR), scheduledById: authorId }),
    await post('unpublished', {
      firstPublishedAt: new Date(now - 30 * HOUR),
      unpublishedAt: new Date(now - HOUR),
      unpublishedById: authorId,
    }),
  );
});

afterAll(async () => {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.blogPost.deleteMany({ where: { id: { in: created } } }),
    migrator.tag.deleteMany({ where: { id: tagId } }),
  ]);
  await migrator.$disconnect();
});

describe('a tag page', () => {
  it('lists its public posts six to a page, each once', async () => {
    const first = await publicReads.listPublic({ page: 1, tag: tagSlug });
    const second = await publicReads.listPublic({ page: 2, tag: tagSlug });
    expect(first).toMatchObject({ total: 9, page: 1, pageCount: 2, tag: { slug: tagSlug } });
    expect(first?.posts).toHaveLength(6);
    expect(second?.posts).toHaveLength(3);
    const listed = [...(first?.posts ?? []), ...(second?.posts ?? [])].map((card) => card.slug);
    expect(listed.toSorted()).toEqual(publicSlugs.toSorted());
    // A page below 1 is the first page.
    expect((await publicReads.listPublic({ page: 0, tag: tagSlug }))?.page).toBe(1);
  });

  it('answers nothing past its last page and for a tag that is not public', async () => {
    expect(await publicReads.listPublic({ page: 3, tag: tagSlug })).toBeNull();
    expect(await publicReads.listPublic({ page: 1, tag: `missing-${TAG}` })).toBeNull();
  });

  it('counts only public posts on the tag', async () => {
    const tags = await publicReads.listPublicTags();
    expect(tags.find((tag) => tag.slug === tagSlug)).toMatchObject({ postCount: 9 });
  });
});

describe('a post page', () => {
  it('opens a public post, and nothing for a hidden one or an address that cannot be one', async () => {
    expect(await publicReads.getPublicPost(publicSlugs[0] ?? '')).toMatchObject({
      title: `Public live0 ${TAG}`,
    });
    for (const slug of [...hiddenSlugs, 'Not A Slug', 'a'.repeat(81)]) {
      expect(await publicReads.getPublicPost(slug)).toBeNull();
    }
  });
});

describe('the sitemap', () => {
  it('names the public posts and the tag, and none of the hidden posts', async () => {
    const urls = (await sitemap()).map((entry) => entry.url);
    for (const slug of publicSlugs) {
      expect(urls.some((url) => url.endsWith(`/blog/${slug}`))).toBe(true);
    }
    for (const slug of hiddenSlugs) {
      expect(urls.some((url) => url.endsWith(`/blog/${slug}`))).toBe(false);
    }
    expect(urls.some((url) => url.endsWith(`/blog/tag/${tagSlug}`))).toBe(true);
  });
});
