import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Role } from '@/server/auth/roles';
import { db } from '@/server/db/client';
import { type Actor, runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';

/*
 * The blog's tables against the real database with the service bypassed (F13): who reads which
 * posts, what the public views show, and that every write path refuses the roles without the
 * blog (the customer, the kitchen and the demo admin) at the database, not only in the action.
 */

let migrator: PrismaClient;
let readonly: PrismaClient;
const DENIED = /permission denied|insufficient_privilege|row-level security/i;
const KEPT = /check_violation|keeps its address|first publication is kept|are kept|violates check/i;
const TAG = uuid().slice(-8);
const HOUR = 3_600_000;

const as = (userId: string, role: Role, isDemo = false): Actor => ({
  kind: 'user',
  userId,
  role,
  isDemo,
});
const anonymous: Actor = { kind: 'anonymous' };

type Who = Role | 'demoAdmin';
const people: Partial<Record<Who, Actor>> = {};
const actor = (name: Who) => people[name] as Actor;
const userId = (name: Who) => (actor(name) as { userId: string }).userId;

const ids = {
  public: '',
  due: '',
  later: '',
  draft: '',
  unpublished: '',
  deleted: '',
};
let tagId = '';
let draftTagId = '';
const created: string[] = [];

async function person(role: Role, demo = false) {
  const id = uuid();
  await migrator.user.create({
    data: {
      id,
      name: `${role} ${id.slice(-6)}`,
      email: `${role}-${id}@test.dev`,
      role,
      isDemo: demo,
      twoFactorEnabled: role !== 'customer',
      emailVerified: true,
    },
  });
  return as(id, role, demo);
}

const complete = (name: string) => ({
  title: `Rls ${name} ${TAG}`,
  slug: `rls-${name}-${TAG}`,
  excerpt: `The ${name} post of the blog row-level security suite, long enough to count.`,
});

async function post(data: Record<string, unknown>) {
  const row = await migrator.blogPost.create({
    data: { authorId: userId('content_editor'), ...data },
    select: { id: true },
  });
  created.push(row.id);
  return row.id;
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  const url = new URL(inject('migratorUrl'));
  url.username = 'foodz_readonly';
  url.password = 'test-readonly';
  readonly = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  for (const role of [
    'customer',
    'partner',
    'kitchen',
    'support',
    'content_editor',
    'admin',
  ] as const) {
    people[role] = await person(role);
  }
  people.demoAdmin = await person('admin', true);

  const now = Date.now();
  ids.public = await post({ ...complete('public'), firstPublishedAt: new Date(now - HOUR) });
  ids.due = await post({
    ...complete('due'),
    scheduledFor: new Date(now - 60_000),
    scheduledById: userId('content_editor'),
  });
  ids.later = await post({
    ...complete('later'),
    scheduledFor: new Date(now + 24 * HOUR),
    scheduledById: userId('content_editor'),
  });
  ids.draft = await post({ ...complete('draft') });
  ids.unpublished = await post({
    ...complete('unpublished'),
    firstPublishedAt: new Date(now - 2 * HOUR),
    unpublishedAt: new Date(now - HOUR),
    unpublishedById: userId('admin'),
    unpublishedReason: 'A staff-only reason',
  });
  ids.deleted = await post({
    title: `Rls deleted ${TAG}`,
    deletedAt: new Date(now - HOUR),
    deletedById: userId('content_editor'),
  });
  tagId = (
    await migrator.tag.create({
      data: { name: `Rls ${TAG}`, slug: `rls-${TAG}`, color: 2 },
      select: { id: true },
    })
  ).id;
  draftTagId = (
    await migrator.tag.create({
      data: { name: `Rlsd ${TAG}`, slug: `rlsd-${TAG}`, color: 3 },
      select: { id: true },
    })
  ).id;
  await migrator.blogPostTag.createMany({
    data: [
      { postId: ids.public, tagId, position: 1 },
      { postId: ids.draft, tagId: draftTagId, position: 1 },
    ],
  });
});

afterAll(async () => {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.blogPost.deleteMany({ where: { id: { in: created } } }),
    migrator.tag.deleteMany({ where: { id: { in: [tagId, draftTagId] } } }),
  ]);
  await migrator.$disconnect();
  await readonly.$disconnect();
});

const seenPosts = (who: Actor) =>
  runAs(who, async (ctx) =>
    (
      await db(ctx).blogPost.findMany({
        where: { id: { in: Object.values(ids) } },
        select: { id: true },
      })
    )
      .map((row) => row.id)
      .toSorted(),
  );

const seenPublic = (who: Actor) =>
  runAs(who, async (ctx) =>
    (
      await db(ctx).$queryRaw<{ id: string }[]>`
        SELECT id FROM blog_public_posts WHERE id = ANY(${Object.values(ids)}::uuid[])`
    )
      .map((row) => row.id)
      .toSorted(),
  );

describe('reading the blog tables', () => {
  it.each(['anonymous', 'customer', 'partner', 'kitchen', 'support'] as const)(
    'gives %s no post, tag or post tag',
    async (name) => {
      const who = name === 'anonymous' ? anonymous : actor(name);
      expect(await seenPosts(who)).toEqual([]);
      const counts = await runAs(
        who,
        (ctx) =>
          db(ctx).$queryRaw<{ posts: number; tags: number; links: number }[]>`
            SELECT
              (SELECT count(*)::int FROM blog_posts WHERE id = ANY(${created}::uuid[])) AS posts,
              (SELECT count(*)::int FROM tags WHERE id IN (${tagId}::uuid, ${draftTagId}::uuid)) AS tags,
              (SELECT count(*)::int FROM blog_post_tags WHERE post_id = ANY(${created}::uuid[])) AS links`,
      );
      expect(counts[0]).toEqual({ posts: 0, tags: 0, links: 0 });
    },
  );

  it.each(['content_editor', 'admin'] as const)('gives %s every post', async (name) => {
    expect(await seenPosts(actor(name))).toEqual(Object.values(ids).toSorted());
  });

  it('gives the demo admin the public posts and their tags only', async () => {
    expect(await seenPosts(actor('demoAdmin'))).toEqual([ids.public, ids.due].toSorted());
    const links = await runAs(actor('demoAdmin'), (ctx) =>
      db(ctx).blogPostTag.findMany({
        where: { postId: { in: created } },
        select: { postId: true },
      }),
    );
    expect(links.map((row) => row.postId)).toEqual([ids.public]);
  });

  it('gives the read-only reporting role nothing', async () => {
    await expect(readonly.$queryRaw`SELECT count(*) FROM blog_posts`).rejects.toThrow(DENIED);
    await expect(readonly.$queryRaw`SELECT count(*) FROM tags`).rejects.toThrow(DENIED);
    await expect(readonly.$queryRaw`SELECT count(*) FROM blog_post_tags`).rejects.toThrow(DENIED);
    await expect(readonly.$queryRaw`SELECT count(*) FROM blog_public_posts`).rejects.toThrow(
      DENIED,
    );
  });
});

const upload = (purpose: 'BLOG_COVER' | 'PARTNER_DOCUMENT', bucket: 'PUBLIC' | 'PRIVATE') =>
  migrator.upload.create({
    data: {
      key: `rls/${uuid()}.webp`,
      bucket,
      purpose,
      status: 'READY',
      ownerId: userId('content_editor'),
      contentType: 'image/webp',
      sizeBytes: 1000,
      width: 1600,
      height: 800,
    },
    select: { id: true, key: true },
  });
const coverKey = async () =>
  (
    await runAs(
      anonymous,
      (ctx) => db(ctx).$queryRaw<{ cover_upload_key: string | null }[]>`
        SELECT cover_upload_key FROM blog_public_posts WHERE id = ${ids.public}::uuid`,
    )
  )[0]?.cover_upload_key;

describe('the public views', () => {
  it.each(['anonymous', 'customer', 'kitchen', 'demoAdmin', 'content_editor'] as const)(
    'show %s the published and due posts only',
    async (name) => {
      const who = name === 'anonymous' ? anonymous : actor(name);
      expect(await seenPublic(who)).toEqual([ids.public, ids.due].toSorted());
    },
  );

  it('carry display columns only', async () => {
    const columns = await migrator.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'blog_public_posts'`;
    const names = columns.map((row) => row.column_name);
    for (const hidden of [
      'author_id',
      'unpublished_reason',
      'unpublished_by',
      'scheduled_by',
      'updated_by',
      'deleted_by',
      'last_save_key',
      'created_key',
      'views',
      'version',
    ]) {
      expect(names).not.toContain(hidden);
    }
  });

  it('list a tag only while a public post carries it', async () => {
    const tags = await runAs(
      anonymous,
      (ctx) =>
        db(ctx).$queryRaw<{ id: string; post_count: number }[]>`
        SELECT id, post_count FROM blog_public_tags
        WHERE id IN (${tagId}::uuid, ${draftTagId}::uuid)`,
    );
    expect(tags).toEqual([{ id: tagId, post_count: 1 }]);
  });

  it('show a cover only when it is a ready blog cover in the public bucket', async () => {
    try {
      const document = await upload('PARTNER_DOCUMENT', 'PRIVATE');
      await migrator.blogPost.update({
        where: { id: ids.public },
        data: { coverUploadId: document.id, coverDecorative: true },
      });
      expect(await coverKey()).toBeNull();
      const privateCover = await upload('BLOG_COVER', 'PRIVATE');
      await migrator.blogPost.update({
        where: { id: ids.public },
        data: { coverUploadId: privateCover.id },
      });
      expect(await coverKey()).toBeNull();
      const cover = await upload('BLOG_COVER', 'PUBLIC');
      await migrator.blogPost.update({
        where: { id: ids.public },
        data: { coverUploadId: cover.id },
      });
      expect(await coverKey()).toBe(cover.key);
    } finally {
      await migrator.blogPost.update({ where: { id: ids.public }, data: { coverUploadId: null } });
    }
  });
});

describe('writes by roles without the blog are refused at the database', () => {
  const refused = ['customer', 'kitchen', 'demoAdmin', 'support', 'partner'] as const;

  it.each(refused)('%s cannot add a post', async (name) => {
    await expect(
      runAs(actor(name), (ctx) =>
        db(ctx).blogPost.create({
          data: { authorId: userId(name), title: `Rls sneaky ${TAG}` },
        }),
      ),
    ).rejects.toThrow(DENIED);
  });

  it.each(refused)('%s cannot change or remove a post', async (name) => {
    const changed = await runAs(actor(name), (ctx) =>
      db(ctx).blogPost.updateMany({
        where: { id: { in: [ids.public, ids.draft] } },
        data: { title: 'Taken over' },
      }),
    );
    expect(changed.count).toBe(0);
    const removed = await runAs(actor(name), (ctx) =>
      db(ctx).blogPost.deleteMany({ where: { id: ids.deleted } }),
    );
    expect(removed.count).toBe(0);
    const raw = await runAs(
      actor(name),
      (ctx) =>
        db(ctx)
          .$executeRaw`UPDATE blog_posts SET featured = false, title = 'Raw' WHERE id = ${ids.public}::uuid`,
    );
    expect(raw).toBe(0);
    const rows = await migrator.blogPost.findMany({
      where: { id: { in: [ids.public, ids.draft, ids.deleted] } },
      select: { title: true },
    });
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.title)).toEqual(
      expect.arrayContaining([`Rls public ${TAG}`, `Rls draft ${TAG}`, `Rls deleted ${TAG}`]),
    );
  });

  it.each(refused)("%s cannot add, change or remove a post's tags", async (name) => {
    await expect(
      runAs(actor(name), (ctx) =>
        db(ctx).blogPostTag.create({
          data: { postId: ids.public, tagId: draftTagId, position: 2 },
        }),
      ),
    ).rejects.toThrow(DENIED);
    const moved = await runAs(actor(name), (ctx) =>
      db(ctx).blogPostTag.updateMany({ where: { postId: ids.public }, data: { position: 3 } }),
    );
    expect(moved.count).toBe(0);
    const removed = await runAs(actor(name), (ctx) =>
      db(ctx).blogPostTag.deleteMany({ where: { postId: ids.public } }),
    );
    expect(removed.count).toBe(0);
    expect(
      await migrator.blogPostTag.findMany({
        where: { postId: ids.public },
        select: { tagId: true, position: true },
      }),
    ).toEqual([{ tagId, position: 1 }]);
  });

  it.each(refused)('%s cannot add, rename or remove a tag', async (name) => {
    await expect(
      runAs(actor(name), (ctx) =>
        db(ctx).tag.create({ data: { name: `Rlsx ${TAG}`, slug: `rlsx-${TAG}`, color: 1 } }),
      ),
    ).rejects.toThrow(DENIED);
    const renamed = await runAs(actor(name), (ctx) =>
      db(ctx).tag.updateMany({ where: { id: tagId }, data: { name: 'Renamed' } }),
    );
    expect(renamed.count).toBe(0);
    const removed = await runAs(actor(name), (ctx) =>
      db(ctx).tag.deleteMany({ where: { id: draftTagId } }),
    );
    expect(removed.count).toBe(0);
    const tags = await migrator.tag.findMany({
      where: { id: { in: [tagId, draftTagId] } },
      select: { name: true },
    });
    expect(tags.map((row) => row.name).toSorted()).toEqual(
      [`Rls ${TAG}`, `Rlsd ${TAG}`].toSorted(),
    );
  });

  it('the app role cannot empty a blog table', async () => {
    await expect(
      runAs(actor('content_editor'), (ctx) => db(ctx).$executeRaw`TRUNCATE blog_post_tags`),
    ).rejects.toThrow(DENIED);
  });
});

describe('writes by the blog staff', () => {
  it.each(['content_editor', 'admin'] as const)(
    '%s adds a draft, tags it and edits it',
    async (name) => {
      const id = await runAs(actor(name), async (ctx) => {
        const row = await db(ctx).blogPost.create({
          data: { authorId: userId(name), title: `Rls ${name} new ${TAG}` },
          select: { id: true },
        });
        await db(ctx).blogPostTag.create({ data: { postId: row.id, tagId, position: 1 } });
        await db(ctx).blogPost.update({
          where: { id: row.id },
          data: { excerpt: 'Edited by the blog staff.' },
        });
        return row.id;
      });
      created.push(id);
      const row = await migrator.blogPost.findUniqueOrThrow({
        where: { id },
        select: { excerpt: true, tags: { select: { tagId: true } } },
      });
      expect(row).toEqual({ excerpt: 'Edited by the blog staff.', tags: [{ tagId }] });
    },
  );
});

describe('what the database keeps whoever asks', () => {
  it("keeps a published post's address and first publication", async () => {
    await expect(
      runAs(actor('content_editor'), (ctx) =>
        db(ctx).blogPost.update({ where: { id: ids.public }, data: { slug: `rls-moved-${TAG}` } }),
      ),
    ).rejects.toThrow(KEPT);
    await expect(
      runAs(actor('admin'), (ctx) =>
        db(ctx).blogPost.update({
          where: { id: ids.unpublished },
          data: { firstPublishedAt: new Date() },
        }),
      ),
    ).rejects.toThrow(KEPT);
  });

  it('keeps a scheduled post whose time came as it keeps a published one', async () => {
    for (const who of ['content_editor', 'admin'] as const) {
      const writes = [
        { slug: `rls-due-moved-${TAG}` },
        { scheduledFor: null, scheduledById: null },
        { scheduledFor: new Date(Date.now() + HOUR) },
      ];
      for (const data of writes) {
        await expect(
          runAs(actor(who), (ctx) => db(ctx).blogPost.update({ where: { id: ids.due }, data })),
        ).rejects.toThrow(KEPT);
      }
      await expect(
        runAs(actor(who), (ctx) => db(ctx).blogPost.delete({ where: { id: ids.due } })),
      ).rejects.toThrow(KEPT);
    }
    // The service's settling, its schedule becoming its first publication, still goes through.
    const due = await migrator.blogPost.findUniqueOrThrow({
      where: { id: ids.due },
      select: { scheduledFor: true },
    });
    await runAs(actor('content_editor'), (ctx) =>
      db(ctx).blogPost.update({
        where: { id: ids.due },
        data: { firstPublishedAt: due.scheduledFor, scheduledFor: null, scheduledById: null },
      }),
    );
  });

  it('removes only a deleted draft that never went public', async () => {
    for (const id of [ids.public, ids.unpublished, ids.draft]) {
      await expect(
        runAs(actor('content_editor'), (ctx) => db(ctx).blogPost.delete({ where: { id } })),
      ).rejects.toThrow(KEPT);
    }
    const extra = await post({
      title: `Rls gone ${TAG}`,
      deletedAt: new Date(),
      deletedById: userId('content_editor'),
    });
    await runAs(actor('content_editor'), (ctx) =>
      db(ctx).blogPost.delete({ where: { id: extra } }),
    );
    expect(await migrator.blogPost.count({ where: { id: extra } })).toBe(0);
  });

  it('refuses a public post without its title, address or excerpt, and a featured draft', async () => {
    await expect(
      runAs(actor('content_editor'), (ctx) =>
        db(ctx).blogPost.update({ where: { id: ids.public }, data: { excerpt: null } }),
      ),
    ).rejects.toThrow(/blog_posts_public_complete|check/i);
    await expect(
      runAs(actor('content_editor'), (ctx) =>
        db(ctx).blogPost.update({ where: { id: ids.draft }, data: { featured: true } }),
      ),
    ).rejects.toThrow(/blog_posts_featured_public|check/i);
  });

  it('refuses a sixth tag on a post', async () => {
    const extraTags = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        migrator.tag.create({
          data: { name: `Rl${n} ${TAG}`, slug: `rl${n}-${TAG}`, color: 1 },
          select: { id: true },
        }),
      ),
    );
    try {
      await runAs(actor('content_editor'), async (ctx) => {
        for (const [index, tag] of extraTags.slice(0, 4).entries()) {
          await db(ctx).blogPostTag.create({
            data: { postId: ids.public, tagId: tag.id, position: index + 2 },
          });
        }
      });
      await expect(
        runAs(actor('content_editor'), (ctx) =>
          db(ctx).blogPostTag.create({
            data: { postId: ids.public, tagId: extraTags[4]!.id, position: 5 },
          }),
        ),
      ).rejects.toThrow(/5 tags|check/i);
    } finally {
      await migrator.blogPostTag.deleteMany({
        where: { tagId: { in: extraTags.map((tag) => tag.id) } },
      });
      await migrator.tag.deleteMany({ where: { id: { in: extraTags.map((tag) => tag.id) } } });
    }
  });
});
