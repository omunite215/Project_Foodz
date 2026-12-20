import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import type { RateLimitPolicy } from '@/server/security/rate-limit';
import { nextHeaders, switchBrowser } from './support/browser';
import { type StaffMember, staffMember } from './support/staff';

/*
 * The blog's limits against the real Redis (F13 F6 and F7): a post's saves, new posts per
 * account whatever id each first save sends, unpublishing with its alert at the 5th in an hour,
 * and tag writes. Counts that would take a long loop are filled through the limiter itself, so
 * each test sends only the requests that matter.
 */

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const actions = await import('@/server/modules/blog/actions');
const tagActions = await import('@/server/modules/blog/tag-actions');
const { takeAttempt } = await import('@/server/security/rate-limit');
const { logger } = await import('@/server/logger');
const { redis } = await import('@/server/redis');

const TAG = uuid().slice(-6);

let migrator: PrismaClient;
let editor: StaffMember;
let admin: StaffMember;
const posts: string[] = [];

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const EMPTY_CREDIT = {
  source: null,
  author: '',
  authorUrl: '',
  originalUrl: '',
  title: '',
  license: null,
};

function draft(extra: Record<string, unknown> = {}) {
  return {
    newId: uuid(),
    key: uuid(),
    title: `Limits ${uuid().slice(-6)}`,
    slug: '',
    excerpt: '',
    document: doc('Rice, kimchi and a fried egg.'),
    cover: { kind: 'none', uploadId: null, alt: '', decorative: false, credit: EMPTY_CREDIT },
    tagIds: [],
    searchTitle: '',
    searchDescription: '',
    ...extra,
  };
}

async function save(staff: StaffMember, input: Record<string, unknown>) {
  switchBrowser(staff.browser);
  const result = await actions.savePostAction(input as never);
  if (result?.data) posts.push(result.data.postId);
  return result;
}

/** Takes `count` points under `policy` for the member, as that many earlier requests would. */
async function fill(policy: RateLimitPolicy, staff: StaffMember, count: number) {
  for (let index = 0; index < count; index += 1) {
    await takeAttempt(policy, `user:${staff.userId}`);
  }
}

async function clearLimits() {
  const keys = [
    ...(await redis.keys(`rl:blog.*user:${editor.userId}*`)),
    ...(await redis.keys(`rl:blog.*user:${admin.userId}*`)),
  ];
  if (keys.length) await redis.del(...keys);
}

/** A published post written straight to the table, as the service leaves one. */
async function publishedPost() {
  const slug = `limits-${uuid().slice(-8)}`;
  const row = await migrator.blogPost.create({
    data: {
      authorId: editor.userId,
      title: `Limits ${slug}`,
      slug,
      excerpt: 'A published post for the blog limits suite, long enough to count.',
      firstPublishedAt: new Date(Date.now() - 3_600_000),
    },
    select: { id: true, version: true },
  });
  posts.push(row.id);
  return row;
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  editor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  admin = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
});

beforeEach(async () => {
  await clearLimits();
});

afterAll(async () => {
  await clearLimits();
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.blogPost.deleteMany({ where: { id: { in: posts } } }),
    migrator.blogPost.deleteMany({ where: { authorId: { in: [editor.userId, admin.userId] } } }),
  ]);
  await migrator.$disconnect();
});

describe('saving', () => {
  it('refuses a fourth save of one post within 6 seconds', async () => {
    const first = await save(editor, draft());
    expect(first?.serverError).toBeUndefined();
    const postId = first.data!.postId;
    let version = first.data!.version;
    for (const word of ['a', 'b']) {
      const next = await save(editor, draft({ postId, expectedVersion: version, title: word }));
      expect(next?.serverError).toBeUndefined();
      version = next.data!.version;
    }
    const fourth = await save(editor, draft({ postId, expectedVersion: version, title: 'c' }));
    expect(fourth?.serverError).toMatchObject({
      code: 'RATE_LIMITED',
      message: expect.stringMatching(/^Saving too fast\. Try again in /),
    });
  });

  it('counts new posts per account, whatever new id each first save sends', async () => {
    const kept = await save(editor, draft());
    expect(kept?.serverError).toBeUndefined();
    await fill('blog.create', editor, 29);

    const refused = await save(editor, draft());
    expect(refused?.serverError).toMatchObject({
      code: 'RATE_LIMITED',
      message: expect.stringMatching(/^You've started a lot of posts this hour\. Try again at /),
    });
    // Saving a post that exists isn't a new one.
    const edited = await save(
      editor,
      draft({ postId: kept.data!.postId, expectedVersion: kept.data!.version, title: 'Edited' }),
    );
    expect(edited?.serverError).toBeUndefined();
  });
});

describe('unpublishing', () => {
  it('alerts at the 5th in an hour and refuses the 31st', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const first = await publishedPost();
    await fill('blog.unpublish', admin, 4);
    switchBrowser(admin.browser);
    const fifth = await actions.unpublishPostAction({
      postId: first.id,
      expectedVersion: first.version,
      reason: 'Out of date.',
    });
    expect(fifth?.serverError).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ alert: 'blog.unpublish-many', userId: admin.userId }),
      'five unpublishes in an hour',
    );
    warn.mockRestore();

    const second = await publishedPost();
    await fill('blog.unpublish', admin, 25);
    switchBrowser(admin.browser);
    const refused = await actions.unpublishPostAction({
      postId: second.id,
      expectedVersion: second.version,
      reason: 'Out of date.',
    });
    expect(refused?.serverError).toMatchObject({
      code: 'RATE_LIMITED',
      message: expect.stringMatching(/^You've unpublished 30 posts this hour\./),
    });
    expect(
      await migrator.blogPost.findUniqueOrThrow({
        where: { id: second.id },
        select: { unpublishedAt: true },
      }),
    ).toEqual({ unpublishedAt: null });
  });
});

describe('tags', () => {
  it('refuses the 61st tag write in an hour', async () => {
    await fill('blog.tag', editor, 60);
    switchBrowser(editor.browser);
    const refused = await tagActions.saveTagAction({ name: `Limit ${TAG}`, color: 1 });
    expect(refused?.serverError).toMatchObject({
      code: 'RATE_LIMITED',
      message: expect.stringMatching(/^You've changed a lot of tags this hour\./),
    });
    expect(await migrator.tag.count({ where: { name: `Limit ${TAG}` } })).toBe(0);
  });
});
