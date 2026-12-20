import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { newBrowser, nextHeaders, switchBrowser } from './support/browser';
import { type StaffMember, staffMember } from './support/staff';

/*
 * F13 posts and tags through their Server Actions: drafts and their saves (replay, stale
 * versions, cleaned text, refused parts and links, sizes, addresses, covers, tags), publishing
 * and its checks, scheduling across the clock change, unpublishing, featuring, deleting, the
 * tags' rules, what visitors then read, and who may do what.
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
const publicReads = await import('@/server/modules/blog/public');
const { redis } = await import('@/server/redis');

const TAG = uuid().slice(-6);
const DAY = 24 * 3_600_000;

let migrator: PrismaClient;
let editor: StaffMember;
let admin: StaffMember;
let support: StaffMember;
let kitchen: StaffMember;
let customer: StaffMember;
let demoAdmin: StaffMember;
let noTwoFactor: StaffMember;
const tagIds: string[] = [];
const posts: string[] = [];

const EMPTY_CREDIT = {
  source: null,
  author: '',
  authorUrl: '',
  originalUrl: '',
  title: '',
  license: null,
};
const OWN_CREDIT = { ...EMPTY_CREDIT, source: 'OWN' };

const words = (count: number, word = 'noodle') =>
  Array.from({ length: count }, (_, index) => `${word}${index}`).join(' ');

const doc = (...content: unknown[]) => ({ type: 'doc', content });
const paragraph = (text: string, marks?: unknown[]) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
});
const linked = (href: string) => doc(paragraph('Read this', [{ type: 'link', attrs: { href } }]));

/** The suite starts far more posts than an editor would in an hour (blog-limits.test.ts). */
async function clearSaveLimits() {
  const keys = [
    ...(await redis.keys('rl:blog.autosave-post:*')),
    ...(await redis.keys('rl:blog.create:*')),
  ];
  if (keys.length) await redis.del(...keys);
}

function draft(extra: Record<string, unknown> = {}) {
  return {
    newId: uuid(),
    key: uuid(),
    title: `Rice bowls ${uuid().slice(-6)}`,
    slug: '',
    excerpt: '',
    document: doc(paragraph(words(10))),
    cover: { kind: 'none', uploadId: null, alt: '', decorative: false, credit: EMPTY_CREDIT },
    tagIds: [],
    searchTitle: '',
    searchDescription: '',
    ...extra,
  };
}

async function save(staff: StaffMember, input: Record<string, unknown>) {
  switchBrowser(staff.browser);
  await clearSaveLimits();
  const result = await actions.savePostAction(input as never);
  if (result?.data) posts.push(result.data.postId);
  return result;
}

async function cover(owner: StaffMember, extra: Record<string, unknown> = {}) {
  const row = await migrator.upload.create({
    data: {
      key: `blog/${uuid()}.webp`,
      bucket: 'PUBLIC',
      purpose: 'BLOG_COVER',
      status: 'READY',
      ownerId: owner.userId,
      contentType: 'image/webp',
      sizeBytes: 42_000,
      width: 1600,
      height: 800,
      processedAt: new Date(),
      ...extra,
    },
    select: { id: true },
  });
  return row.id;
}

/** Everything publishing asks for: a title, address, excerpt, 120 words, a tag and a cover. */
async function readyInput(staff: StaffMember, extra: Record<string, unknown> = {}) {
  const title = `Kimchi notes ${uuid().slice(-6)}`;
  return draft({
    title,
    slug: `kimchi-notes-${uuid().slice(-6)}`,
    excerpt: 'How our kitchen ferments napa cabbage for three weeks, and what it adds to the stew.',
    document: doc(
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'The jars' }] },
      paragraph(words(120)),
    ),
    cover: {
      kind: 'upload',
      uploadId: await cover(staff),
      alt: 'Jars of kimchi on a shelf',
      decorative: false,
      credit: OWN_CREDIT,
    },
    tagIds: [tagIds[0]],
    searchDescription: 'How the Foodz kitchen ferments napa cabbage for three weeks for its stew.',
    ...extra,
  });
}

async function readyDraft(staff: StaffMember, extra: Record<string, unknown> = {}) {
  const result = await save(staff, await readyInput(staff, extra));
  expect(result?.serverError).toBeUndefined();
  return result.data!.view;
}

async function published(staff: StaffMember, extra: Record<string, unknown> = {}) {
  const view = await readyDraft(staff, extra);
  switchBrowser(staff.browser);
  const result = await actions.publishPostAction({
    postId: view.id,
    expectedVersion: view.version,
  });
  expect(result?.serverError).toBeUndefined();
  return result.data!.view;
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  editor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  admin = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  support = await staffMember(migrator, 'support');
  kitchen = await staffMember(migrator, 'kitchen');
  customer = await staffMember(migrator, 'customer');
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
  noTwoFactor = await staffMember(migrator, 'content_editor', { twoFactor: false });
  for (const [index, name] of [
    'Bowls',
    'Ferments',
    'Spice',
    'Street',
    'Sweet',
    'Soups',
  ].entries()) {
    const tag = await migrator.tag.create({
      data: { name: `${name} ${TAG}`, slug: `${name.toLowerCase()}-${TAG}`, color: index + 1 },
      select: { id: true },
    });
    tagIds.push(tag.id);
  }
});

beforeEach(async () => {
  await clearSaveLimits();
});

afterAll(async () => {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.blogPost.deleteMany({ where: { id: { in: posts } } }),
    migrator.blogPost.deleteMany({ where: { authorId: { in: [editor.userId, admin.userId] } } }),
  ]);
  await migrator.tag.deleteMany({ where: { id: { in: tagIds } } });
  await migrator.tag.deleteMany({ where: { slug: { endsWith: TAG } } });
  await migrator.$disconnect();
});

describe('who may use the blog', () => {
  it.each([
    ['customer', () => customer],
    ['kitchen', () => kitchen],
    ['support', () => support],
  ])('refuses the %s', async (_name, who) => {
    const staff = who();
    switchBrowser(staff.browser);
    expect((await actions.postsListAction({}))?.serverError?.code).toBe('FORBIDDEN');
    expect((await save(staff, draft()))?.serverError?.code).toBe('FORBIDDEN');
    expect((await tagActions.tagsListAction())?.serverError?.code).toBe('FORBIDDEN');
  });

  it('lets the demo admin read and nothing more', async () => {
    switchBrowser(demoAdmin.browser);
    const list = await actions.postsListAction({});
    expect(list?.serverError).toBeUndefined();
    expect(list?.data?.canCreate).toBe(false);
    expect((await save(demoAdmin, draft()))?.serverError?.code).toBe('DEMO_READ_ONLY');
    switchBrowser(demoAdmin.browser);
    expect(
      (await tagActions.saveTagAction({ name: `Demo ${TAG}`, color: 1 }))?.serverError,
    ).toMatchObject({ code: 'DEMO_READ_ONLY', message: 'Read-only in the demo' });
  });

  it('asks staff without two-factor to set it up, and signed-out callers to sign in', async () => {
    expect((await save(noTwoFactor, draft()))?.serverError?.code).toBe('TWO_FACTOR_REQUIRED');
    switchBrowser(newBrowser());
    expect((await actions.savePostAction(draft() as never))?.serverError?.code).toBe(
      'UNAUTHENTICATED',
    );
  });
});

const edits = (postId: string) =>
  migrator.auditLog.count({ where: { action: 'blog.post-edited', targetId: postId } });

describe('the audit of edits', () => {
  it('records every edit to a published post, and one per 10 minutes for a draft', async () => {
    const input = await readyInput(editor);
    const first = await save(editor, input);
    const postId = first.data!.postId;
    const edit = (version: number, title: string) =>
      save(editor, { ...input, key: uuid(), postId, expectedVersion: version, title });
    const draftOne = await edit(first.data!.version, `${input.title} a`);
    const draftTwo = await edit(draftOne.data!.version, `${input.title} b`);
    expect(await edits(postId)).toBe(1);
    switchBrowser(editor.browser);
    const live = await actions.publishPostAction({
      postId,
      expectedVersion: draftTwo.data!.version,
    });
    expect(live?.serverError).toBeUndefined();
    const liveOne = await edit(live.data!.view.version, `${input.title} c`);
    expect(liveOne?.serverError).toBeUndefined();
    await edit(liveOne.data!.version, `${input.title} d`);
    expect(await edits(postId)).toBe(3);
  });
});

describe('saving a draft', () => {
  it('creates it once, however often the first save is repeated', async () => {
    const input = draft();
    const first = await save(editor, input);
    expect(first?.data).toMatchObject({ created: true, replayed: false, version: 1 });
    const again = await save(editor, input);
    expect(again?.data).toMatchObject({ postId: first?.data?.postId, replayed: true });
    expect(await migrator.blogPost.count({ where: { title: input.title } })).toBe(1);
    expect(first?.data?.view).toMatchObject({ state: 'draft', title: input.title });
  });

  it('refuses a save made against an older version, naming who saved', async () => {
    const created = await save(editor, draft());
    const postId = created.data!.postId;
    const second = await save(admin, draft({ postId, expectedVersion: 1, title: 'Admin title' }));
    expect(second?.data?.version).toBe(2);
    const stale = await save(editor, draft({ postId, expectedVersion: 1, title: 'Mine' }));
    expect(stale?.serverError).toMatchObject({ code: 'STALE_VERSION' });
    expect(stale?.serverError?.message).toContain('Foodz Admin saved changes');
  });

  it('keeps markup typed as text, and never stores HTML', async () => {
    const title = `<script>alert("x")</script> Night ${TAG}`;
    const result = await save(
      editor,
      draft({ title, document: doc(paragraph('<img src=x onerror=alert(1)> tasty')) }),
    );
    expect(result?.serverError).toBeUndefined();
    const row = await migrator.blogPost.findUniqueOrThrow({
      where: { id: result.data!.postId },
      select: { title: true, content: true },
    });
    expect(row.title).toBe(title);
    expect(JSON.stringify(row.content)).toContain('<img src=x onerror=alert(1)> tasty');
  });

  it.each([
    ['javascript:alert(1)'],
    ['http://example.com/plain'],
    ['//evil.example/path'],
    ['https://user:pass@example.com'],
  ])('refuses the link %s', async (href) => {
    const result = await save(editor, draft({ document: linked(href) }));
    expect(result?.serverError?.code).toBe('LINK_NOT_ALLOWED');
  });

  it('keeps links to this site and to secure websites', async () => {
    for (const href of ['/menu', '/blog/some-post', 'https://www.example.com/a?b=c']) {
      // oxlint-disable-next-line no-await-in-loop
      const result = await save(editor, draft({ document: linked(href) }));
      expect(result?.serverError).toBeUndefined();
    }
  });

  it.each([
    ['a heading level 1', doc({ type: 'heading', attrs: { level: 1 }, content: [] })],
    ['a table', doc({ type: 'table', content: [] })],
    ['code', doc({ type: 'codeBlock', content: [{ type: 'text', text: 'x' }] })],
    ['a style', doc({ type: 'paragraph', attrs: { style: 'color:red' }, content: [] })],
  ])('refuses %s, keeping nothing of the save', async (_part, document) => {
    const result = await save(editor, draft({ document }));
    expect(result?.serverError?.code).toBe('DOCUMENT_INVALID');
  });

  it('refuses more than 5,000 words, and a body over 200 KB', async () => {
    const many = doc(...Array.from({ length: 51 }, () => paragraph(words(100))));
    expect((await save(editor, draft({ document: many })))?.serverError).toMatchObject({
      code: 'DOCUMENT_TOO_LONG',
    });
    const long = 'x'.repeat(50);
    const heavy = doc(
      ...Array.from({ length: 45 }, () =>
        paragraph(Array.from({ length: 90 }, (_, index) => `${long}${index}`).join(' ')),
      ),
    );
    expect((await save(editor, draft({ document: heavy })))?.serverError).toMatchObject({
      code: 'DOCUMENT_TOO_LONG',
    });
  });

  it('checks the address: its pattern, the reserved words and the ones taken', async () => {
    expect((await save(editor, draft({ slug: 'tag' })))?.serverError?.details).toMatchObject({
      problems: [{ field: 'slug', code: 'SLUG_RESERVED' }],
    });
    expect((await save(editor, draft({ slug: 'no spaces!' })))?.serverError?.code).toBe(
      'INVALID_INPUT',
    );
    const slug = `ramen-${TAG}`;
    expect((await save(editor, draft({ slug })))?.serverError).toBeUndefined();
    const taken = await save(editor, draft({ slug }));
    expect(taken?.serverError?.details).toMatchObject({
      problems: [{ field: 'slug', code: 'SLUG_TAKEN', suggestion: `${slug}-2` }],
    });
  });

  it('takes only its own fresh cover upload', async () => {
    const none = await save(
      editor,
      draft({
        cover: { kind: 'upload', uploadId: uuid(), alt: '', decorative: true, credit: OWN_CREDIT },
      }),
    );
    expect(none?.serverError?.details).toMatchObject({ problems: [{ code: 'PICTURE_NOT_FOUND' }] });
    const theirs = await save(
      editor,
      draft({
        cover: {
          kind: 'upload',
          uploadId: await cover(admin),
          alt: '',
          decorative: true,
          credit: OWN_CREDIT,
        },
      }),
    );
    expect(theirs?.serverError?.details).toMatchObject({
      problems: [{ code: 'PICTURE_NOT_FOUND' }],
    });
    const old = await save(
      editor,
      draft({
        cover: {
          kind: 'upload',
          uploadId: await cover(editor, { createdAt: new Date(Date.now() - 2 * DAY) }),
          alt: '',
          decorative: true,
          credit: OWN_CREDIT,
        },
      }),
    );
    expect(old?.serverError?.details).toMatchObject({ problems: [{ code: 'PICTURE_NOT_FOUND' }] });
  });

  it('refuses a credit link that is not https and a license that cannot be used', async () => {
    const credit = {
      ...EMPTY_CREDIT,
      source: 'FLICKR',
      author: 'Ann',
      originalUrl: 'http://flickr.com/x',
      license: 'CC_BY_4_0',
    };
    const base = {
      kind: 'upload',
      alt: 'A bowl',
      decorative: false,
    };
    const http = await save(
      editor,
      draft({ cover: { ...base, uploadId: await cover(editor), credit } }),
    );
    expect(http?.serverError?.fieldErrors).toMatchObject({
      'cover.credit.originalUrl': ['Links must start with https://.'],
    });
    const nd = await save(
      editor,
      draft({
        cover: {
          ...base,
          uploadId: await cover(editor),
          credit: { ...credit, originalUrl: 'https://flickr.com/x', license: 'CC_BY_NC_ND' },
        },
      }),
    );
    expect(nd?.serverError?.details).toMatchObject({
      problems: [{ code: 'LICENSE_NOT_ALLOWED' }],
    });
  });

  it('takes up to five tags', async () => {
    const six = await save(editor, draft({ tagIds }));
    expect(six?.serverError?.details).toMatchObject({ problems: [{ code: 'TOO_MANY_TAGS' }] });
    const five = await save(editor, draft({ tagIds: tagIds.slice(0, 5) }));
    expect(five?.data?.view.tagIds).toEqual(tagIds.slice(0, 5));
  });
});

describe('publishing', () => {
  it('stops a draft that is not ready, saying what it needs', async () => {
    const created = await save(editor, draft());
    const view = created.data!.view;
    expect(view.checks.stops.map((check) => check.code)).toEqual(
      expect.arrayContaining(['EXCERPT_LENGTH', 'TOO_FEW_WORDS', 'TAG_REQUIRED', 'COVER_REQUIRED']),
    );
    switchBrowser(editor.browser);
    const result = await actions.publishPostAction({
      postId: view.id,
      expectedVersion: view.version,
    });
    expect(result?.serverError?.code).toBe('NOT_READY_TO_PUBLISH');
  });

  it('publishes a ready draft, which visitors then read', async () => {
    const view = await published(editor);
    expect(view.state).toBe('published');
    const post = await publicReads.getPublicPost(view.slug);
    expect(post).toMatchObject({ title: view.title, excerpt: view.excerpt });
    expect(post?.blocks[0]).toMatchObject({ kind: 'heading' });
    expect(post?.cover?.alt).toBe('Jars of kimchi on a shelf');
  });

  it('lets one of two posts with the same title go live when both publish at once', async () => {
    const title = `Same title ${TAG}`;
    const a = await readyDraft(editor, { title });
    const b = await readyDraft(admin, { title });
    switchBrowser(editor.browser);
    const first = actions.publishPostAction({ postId: a.id, expectedVersion: a.version });
    switchBrowser(admin.browser);
    const second = actions.publishPostAction({ postId: b.id, expectedVersion: b.version });
    const results = await Promise.all([first, second]);
    expect(results.filter((result) => result?.data).length).toBe(1);
    expect(
      results.filter((result) => result?.serverError).map((r) => r?.serverError?.code),
    ).toEqual(['NOT_READY_TO_PUBLISH']);
  });

  it('keeps a published address', async () => {
    const view = await published(editor);
    const moved = await save(
      editor,
      await readyInput(editor, {
        postId: view.id,
        expectedVersion: view.version,
        title: view.title,
        slug: `${view.slug}-moved`,
      }),
    );
    expect(moved?.serverError?.code).toBe('FIELD_NOT_ALLOWED');
  });

  it('features only a published post, one at a time', async () => {
    const drafted = await readyDraft(editor);
    switchBrowser(editor.browser);
    expect(
      (await actions.featurePostAction({ postId: drafted.id, on: true }))?.serverError?.code,
    ).toBe('POST_NOT_PUBLISHED');
    const one = await published(editor);
    const two = await published(editor);
    switchBrowser(editor.browser);
    await actions.featurePostAction({ postId: one.id, on: true });
    const second = await actions.featurePostAction({ postId: two.id, on: true });
    expect(second?.data?.view.featured).toBe(true);
    expect(await migrator.blogPost.count({ where: { featured: true } })).toBe(1);
  });

  it('unpublishes and publishes again, with visitors following', async () => {
    const view = await published(editor);
    switchBrowser(admin.browser);
    const off = await actions.unpublishPostAction({
      postId: view.id,
      expectedVersion: view.version,
      reason: 'A supplier asked us to wait',
    });
    expect(off?.data?.view.state).toBe('unpublished');
    expect(await publicReads.getPublicPost(view.slug)).toBeNull();
    const back = await actions.republishPostAction({
      postId: view.id,
      expectedVersion: off.data!.view.version,
    });
    expect(back?.data?.view.state).toBe('published');
    expect(await publicReads.getPublicPost(view.slug)).not.toBeNull();
  });
});

describe('scheduling', () => {
  it('refuses a time in the past and a time the clocks skip', async () => {
    const view = await readyDraft(editor);
    switchBrowser(editor.browser);
    const past = await actions.schedulePostAction({
      postId: view.id,
      expectedVersion: view.version,
      date: '2026-01-02',
      time: '09:00',
    });
    expect(past?.serverError?.details).toMatchObject({
      problems: [{ field: 'time', code: 'SCHEDULE_INVALID' }],
    });
    const gap = await actions.schedulePostAction({
      postId: view.id,
      expectedVersion: view.version,
      date: '2027-03-14',
      time: '02:30',
    });
    expect(gap?.serverError?.details).toMatchObject({
      problems: [{ field: 'time', code: 'TIME_DOES_NOT_EXIST' }],
    });
  });

  it('schedules a ready draft, hidden until its time, and cancels it', async () => {
    const view = await readyDraft(editor);
    switchBrowser(editor.browser);
    const later = await actions.schedulePostAction({
      postId: view.id,
      expectedVersion: view.version,
      date: '2027-06-01',
      time: '09:00',
    });
    expect(later?.data?.view.state).toBe('scheduled');
    expect(await publicReads.getPublicPost(view.slug)).toBeNull();
    const cancelled = await actions.cancelScheduleAction({
      postId: view.id,
      expectedVersion: later.data!.view.version,
    });
    expect(cancelled?.data?.view.state).toBe('draft');
  });

  it('shows a due scheduled post to visitors', async () => {
    const view = await readyDraft(editor);
    await migrator.blogPost.update({
      where: { id: view.id },
      data: { scheduledFor: new Date(Date.now() - 60_000), scheduledById: editor.userId },
    });
    expect(await publicReads.getPublicPost(view.slug)).toMatchObject({ title: view.title });
  });
});

describe('deleting', () => {
  it('deletes and restores a draft, never a published post', async () => {
    const drafted = await readyDraft(editor);
    switchBrowser(editor.browser);
    const gone = await actions.deletePostDraftAction({
      postId: drafted.id,
      expectedVersion: drafted.version,
    });
    expect(gone?.data?.view.state).toBe('deleted');
    expect(
      (await save(editor, draft({ postId: drafted.id, expectedVersion: gone.data!.view.version })))
        ?.serverError?.code,
    ).toBe('INVALID_STATE');
    switchBrowser(editor.browser);
    const back = await actions.restoreDeletedPostAction({ postId: drafted.id });
    expect(back?.data?.view.state).toBe('draft');
    const live = await published(editor);
    switchBrowser(editor.browser);
    const refused = await actions.deletePostDraftAction({
      postId: live.id,
      expectedVersion: live.version,
    });
    expect(refused?.serverError?.code).toBe('POST_WAS_PUBLISHED');
  });
});

describe('tags', () => {
  it('adds a tag, refuses a second with the same name, and asks before a rename', async () => {
    switchBrowser(editor.browser);
    const added = await tagActions.saveTagAction({ name: `Grill ${TAG}`, color: 4 });
    expect(added?.data?.tag).toMatchObject({ slug: `grill-${TAG}` });
    const twin = await tagActions.saveTagAction({ name: `grill ${TAG}`, color: 2 });
    expect(twin?.serverError?.details).toMatchObject({ problems: [{ code: 'TAG_TAKEN' }] });
    const view = await published(editor, { tagIds: [added.data!.tag.id] });
    expect(view.tagIds).toEqual([added.data!.tag.id]);
    switchBrowser(editor.browser);
    const rename = await tagActions.saveTagAction({
      tagId: added.data!.tag.id,
      name: `Barbecue ${TAG}`,
      color: 4,
    });
    expect(rename?.serverError?.code).toBe('RENAME_CONFIRM_NEEDED');
    const confirmed = await tagActions.saveTagAction({
      tagId: added.data!.tag.id,
      name: `Barbecue ${TAG}`,
      color: 4,
      confirmRename: true,
    });
    expect(confirmed?.data?.tag).toMatchObject({ name: `Barbecue ${TAG}`, slug: `grill-${TAG}` });
    const last = await tagActions.deleteTagAction({ tagId: added.data!.tag.id });
    expect(last?.serverError?.code).toBe('TAG_LAST_ON_POST');
  });

  it('lists a public tag on the blog and opens its page', async () => {
    const view = await published(editor, { tagIds: [tagIds[1]] });
    const page = await publicReads.listPublic({ page: 1, tag: `ferments-${TAG}` });
    expect(page?.tag).toMatchObject({ slug: `ferments-${TAG}` });
    expect(page?.posts.map((post) => post.slug)).toContain(view.slug);
    expect(await publicReads.listPublic({ page: 1, tag: `nothing-${TAG}` })).toBeNull();
  });
});
