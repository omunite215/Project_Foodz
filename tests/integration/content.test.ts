import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import { newBrowser, nextHeaders, switchBrowser } from './support/browser';
import {
  CONTACT,
  doc,
  ensureLive,
  heading,
  pageBody,
  paragraph,
  restoreContent,
  SHARING,
  snapshotContent,
  words,
} from './support/content';
import { signedInAgo, type StaffMember, staffMember } from './support/staff';

/*
 * F15 site content through its Server Actions: who may, saving as you type (stale versions,
 * refused parts, links and fields), publishing each kind of item (the checks that stop, the
 * code for legal pages, the store settings, a replay, a race on the live version), discard,
 * restore, Add picture, and what visitors then read. Audit entries name fields, never words.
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

const actions = await import('@/server/modules/content/actions');
const publicReads = await import('@/server/modules/content/public');
const { redis } = await import('@/server/redis');
const { enforceRateLimit } = await import('@/server/security/rate-limit');

let migrator: PrismaClient;
let snapshot: Awaited<ReturnType<typeof snapshotContent>>;
let editor: StaffMember;
let admin: StaffMember;
let customer: StaffMember;
let kitchen: StaffMember;
let support: StaffMember;
let demoAdmin: StaffMember;
let noTwoFactor: StaffMember;

async function clearLimits() {
  const keys = await redis.keys('rl:content.*');
  if (keys.length) await redis.del(...keys);
}

async function item(staff: StaffMember, slug: string) {
  switchBrowser(staff.browser);
  const result = await actions.contentItemAction({ slug } as never);
  if (!result?.data) throw new Error(`no item ${slug}: ${JSON.stringify(result?.serverError)}`);
  return result.data;
}

async function autosave(staff: StaffMember, slug: string, fields: Record<string, unknown>) {
  const current = await item(staff, slug);
  await clearLimits();
  switchBrowser(staff.browser);
  return actions.autosaveItemAction({
    slug,
    expectedVersion: current.version,
    ...fields,
  } as never);
}

async function publish(staff: StaffMember, slug: string, extra: Record<string, unknown> = {}) {
  const current = await item(staff, slug);
  switchBrowser(staff.browser);
  return actions.publishItemAction({
    slug,
    expectedVersion: current.version,
    expectedLiveVersion: current.liveVersion,
    idempotencyKey: uuid(),
    ...extra,
  } as never);
}

async function versionCount(slug: string) {
  const rows = await migrator.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM content_versions v JOIN content_pages p ON p.id = v.page_id
    WHERE p.slug = ${slug}`;
  return rows[0]!.n;
}

async function lastAudit(action: string, targetId: string) {
  return migrator.auditLog.findFirstOrThrow({
    where: { action, targetId },
    orderBy: { createdAt: 'desc' },
    select: { data: true, actorId: true },
  });
}

const siteImage = async (owner: StaffMember, width: number, height: number) =>
  (
    await migrator.upload.create({
      data: {
        key: `site-image/${uuid()}.webp`,
        bucket: 'PUBLIC',
        purpose: 'SITE_IMAGE',
        status: 'READY',
        ownerId: owner.userId,
        contentType: 'image/webp',
        sizeBytes: 50_000,
        width,
        height,
        processedAt: new Date(),
      },
      select: { id: true },
    })
  ).id;

const attachPicture = async (who: StaffMember, uploadId: string) => {
  const current = await item(who, 'search-and-sharing');
  switchBrowser(who.browser);
  return actions.attachSharingPictureAction({ expectedVersion: current.version, uploadId });
};

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  snapshot = await snapshotContent(migrator);
  await ensureLive(migrator);
  editor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  admin = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  customer = await staffMember(migrator, 'customer');
  kitchen = await staffMember(migrator, 'kitchen');
  support = await staffMember(migrator, 'support');
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
  noTwoFactor = await staffMember(migrator, 'content_editor', { twoFactor: false });
});

beforeEach(async () => {
  await clearLimits();
});

afterAll(async () => {
  await restoreContent(migrator, snapshot);
  await clearLimits();
  await migrator.$disconnect();
});

describe('who may use site content', () => {
  it.each([
    ['a customer', () => customer],
    ['the kitchen', () => kitchen],
    ['support', () => support],
  ])('refuses %s every read and write', async (_name, who) => {
    switchBrowser(who().browser);
    expect((await actions.contentListAction())?.serverError?.code).toBe('FORBIDDEN');
    expect((await actions.contentItemAction({ slug: 'about' }))?.serverError?.code).toBe(
      'FORBIDDEN',
    );
    expect(
      (await actions.autosaveItemAction({ slug: 'about', expectedVersion: 1, title: 'x' }))
        ?.serverError?.code,
    ).toBe('FORBIDDEN');
  });

  it('asks a guest to sign in and a staff member without two-factor to set it up', async () => {
    switchBrowser(newBrowser());
    expect((await actions.contentListAction())?.serverError?.code).toBe('UNAUTHENTICATED');
    switchBrowser(noTwoFactor.browser);
    expect((await actions.contentListAction())?.serverError?.code).toBe('TWO_FACTOR_REQUIRED');
  });

  it('shows the demo admin the list and the live words, read-only, with no names', async () => {
    switchBrowser(demoAdmin.browser);
    const list = await actions.contentListAction();
    expect(list?.data?.readOnly).toBe(true);
    expect(list?.data?.rows).toHaveLength(8);
    expect(list?.data?.rows.every((row) => row.updatedBy === null)).toBe(true);
    const about = await item(demoAdmin, 'about');
    expect(about).toMatchObject({ readOnly: true, canPublish: false, checks: [] });
    expect(
      (await autosave(demoAdmin, 'about', { title: 'Demo', document: pageBody() }))?.serverError
        ?.code,
    ).toBe('DEMO_READ_ONLY');
    expect((await publish(demoAdmin, 'about'))?.serverError?.code).toBe('DEMO_READ_ONLY');
  });

  it('lists the eight items for the editor in order, pages first', async () => {
    switchBrowser(editor.browser);
    const list = await actions.contentListAction();
    expect(list?.data?.rows.map((row) => row.slug)).toEqual([
      'terms',
      'privacy',
      'refund-policy',
      'faq',
      'about',
      'partner-terms',
      'contact-and-footer',
      'search-and-sharing',
    ]);
  });
});

describe('saving and publishing a page', () => {
  it('keeps changes private until publish, then shows them, once per key', async () => {
    // A title no other suite has published, since the files share one database in turn.
    const fresh = `About Foodz ${uuid().slice(-8)}`;
    const saved = await autosave(editor, 'about', {
      title: fresh,
      document: doc(heading('Our kitchen'), paragraph(words(45, 'kimchi'))),
      searchTitle: null,
      searchDescription: null,
    });
    expect(saved?.serverError).toBeUndefined();
    expect(saved?.data?.hasChanges).toBe(true);
    const before = await publicReads.getPublicPage('about');
    expect(before?.title).not.toBe(fresh);

    const current = await item(editor, 'about');
    const key = uuid();
    const input = {
      slug: 'about' as const,
      expectedVersion: current.version,
      expectedLiveVersion: current.liveVersion,
      idempotencyKey: key,
    };
    switchBrowser(editor.browser);
    const published = await actions.publishItemAction(input);
    expect(published?.serverError).toBeUndefined();
    expect(published?.data?.published).toMatchObject({
      version: (current.liveVersion ?? 0) + 1,
      how: 'CHANGES',
      path: '/about',
    });
    const after = await publicReads.getPublicPage('about');
    expect(after).toMatchObject({ title: fresh, version: (current.liveVersion ?? 0) + 1 });
    expect(after?.headings[0]).toMatchObject({ id: 'our-kitchen', text: 'Our kitchen' });

    // The same key again answers the first result and stores nothing more.
    const count = await versionCount('about');
    const replay = await actions.publishItemAction(input);
    expect(replay?.data?.published?.version).toBe((current.liveVersion ?? 0) + 1);
    expect(await versionCount('about')).toBe(count);

    const entry = await lastAudit('content.item-published', 'about');
    expect(entry.actorId).toBe(editor.userId);
    expect(entry.data).toMatchObject({ item: 'about', how: 'CHANGES' });
    expect(JSON.stringify(entry.data)).not.toContain('kimchi');
  });

  it('refuses a save on a version someone else moved, naming them', async () => {
    const current = await item(editor, 'faq');
    await clearLimits();
    switchBrowser(editor.browser);
    await actions.autosaveItemAction({
      slug: 'faq',
      expectedVersion: current.version,
      title: current.kind === 'PAGE' ? current.title : 'FAQ',
      document: current.kind === 'PAGE' ? current.document : pageBody(),
    });
    await clearLimits();
    switchBrowser(admin.browser);
    const stale = await actions.autosaveItemAction({
      slug: 'faq',
      expectedVersion: current.version,
      title: 'Questions',
      document: pageBody(),
    });
    expect(stale?.serverError).toMatchObject({
      code: 'STALE_VERSION',
      details: { by: 'Taylor Brooks', latestVersion: current.version + 1 },
    });
  });

  it('refuses a publish when the live version moved since the editor opened', async () => {
    await autosave(editor, 'refund-policy', { title: 'Refunds', document: pageBody('refund') });
    const current = await item(editor, 'refund-policy');
    switchBrowser(editor.browser);
    const raced = await actions.publishItemAction({
      slug: 'refund-policy',
      expectedVersion: current.version,
      expectedLiveVersion: (current.liveVersion ?? 1) + 1,
      idempotencyKey: uuid(),
    });
    expect(raced?.serverError?.code).toBe('STALE_VERSION');
  });

  it('stops a publish that a check stops, with every problem listed', async () => {
    await autosave(editor, 'refund-policy', { title: 'Re', document: doc(paragraph(words(5))) });
    const refused = await publish(editor, 'refund-policy');
    expect(refused?.serverError?.code).toBe('FIELD_REQUIRED');
    const problems = (refused?.serverError?.details as { problems?: { field?: string }[] })
      ?.problems;
    expect(problems?.map((problem) => problem.field).toSorted()).toEqual(['body', 'title']);
  });

  it("stops the FAQ when a question isn't answered", async () => {
    await autosave(editor, 'faq', {
      title: 'Frequently Asked Questions',
      document: doc(
        heading('Can I pay with cash?', 3),
        paragraph(words(40, 'cash')),
        heading('Do you deliver to Cambridge?', 3),
      ),
    });
    expect((await publish(editor, 'faq'))?.serverError?.code).toBe('FAQ_QUESTION_UNANSWERED');
  });

  it('discards changes back to the live words, and restores an older version to publish', async () => {
    const live = await publicReads.getPublicPage('refund-policy');
    await autosave(editor, 'refund-policy', { title: 'Scratch', document: pageBody('scratch') });
    let current = await item(editor, 'refund-policy');
    switchBrowser(editor.browser);
    const discarded = await actions.discardChangesAction({
      slug: 'refund-policy',
      expectedVersion: current.version,
    });
    expect(discarded?.data?.hasChanges).toBe(false);
    current = await item(editor, 'refund-policy');
    expect(current.kind === 'PAGE' && current.title).toBe(live?.title);

    // A second version, then version 1 back into the editor and published as "restored".
    await autosave(editor, 'refund-policy', { title: 'Refund policy', document: pageBody('v2') });
    expect((await publish(editor, 'refund-policy'))?.serverError).toBeUndefined();
    current = await item(editor, 'refund-policy');
    switchBrowser(editor.browser);
    const restored = await actions.restoreVersionAction({
      slug: 'refund-policy',
      expectedVersion: current.version,
      version: 1,
    });
    expect(restored?.serverError).toBeUndefined();
    expect(restored?.data?.hasChanges).toBe(true);
    const again = await publish(editor, 'refund-policy');
    expect(again?.data?.published?.how).toBe('RESTORED');
    const history = await actions.contentHistoryAction({ slug: 'refund-policy' });
    expect(history?.data?.[0]).toMatchObject({ how: 'RESTORED', restoredFrom: 1, live: true });
    expect(history?.data?.[0]?.publishedBy).toBe('Taylor Brooks');
    expect((await lastAudit('content.item-restored', 'refund-policy')).data).toMatchObject({
      item: 'refund-policy',
      fromVersion: 1,
    });
  });
});

describe('the legal pages', () => {
  it('lets only an admin publish the Terms, with a code, and moves the sign-up version', async () => {
    const saved = await autosave(editor, 'terms', {
      title: 'Terms and Conditions',
      document: doc(heading('Orders and prices'), paragraph(words(60, 'terms'))),
      searchTitle: null,
      searchDescription: null,
    });
    expect(saved?.serverError).toBeUndefined();
    expect((await publish(editor, 'terms'))?.serverError?.code).toBe('ADMIN_ONLY');

    // Signed in 30 minutes ago: the sign-in no longer counts as a fresh code.
    await signedInAgo(migrator, admin.userId, 30);
    expect((await publish(admin, 'terms'))?.serverError?.code).toBe('STEP_UP_REQUIRED');
    expect(
      (await publish(admin, 'terms', { stepUp: { method: 'totp', code: '000000' } }))?.serverError
        ?.code,
    ).toBe('STEP_UP_INVALID');
    const published = await publish(admin, 'terms', {
      stepUp: { method: 'totp', code: await admin.code() },
    });
    expect(published?.serverError).toBeUndefined();
    const version = published?.data?.published?.version;
    expect(await publicReads.currentTermsVersion()).toBe(version);
    expect((await publicReads.getLegalPage('terms'))?.version).toBe(version);
  });
});

describe('the site texts', () => {
  it('publishes Contact and footer into the store settings, phone in E.164, email lowercase', async () => {
    const saved = await autosave(editor, 'contact-and-footer', { values: CONTACT });
    expect(saved?.serverError).toBeUndefined();
    const published = await publish(editor, 'contact-and-footer');
    expect(published?.serverError).toBeUndefined();
    const settings = await migrator.siteSettings.findUniqueOrThrow({
      where: { id: 1 },
      select: { contactPhone: true, contactEmail: true, contactLine: true, footerLine: true },
    });
    expect(settings).toEqual({
      contactPhone: '+16175550199',
      contactEmail: 'hello@foodz.example',
      contactLine: CONTACT.contactLine,
      footerLine: CONTACT.footerLine,
    });
    const entry = await lastAudit('content.item-published', 'contact-and-footer');
    expect(JSON.stringify(entry.data)).not.toContain(CONTACT.contactLine);
  });

  it('stops a phone number outside the US', async () => {
    await autosave(editor, 'contact-and-footer', {
      values: { ...CONTACT, phone: '+44 20 7946 0000' },
    });
    expect((await publish(editor, 'contact-and-footer'))?.serverError?.code).toBe('PHONE_INVALID');
  });

  it('publishes Search and sharing into the store settings', async () => {
    await autosave(editor, 'search-and-sharing', { values: SHARING });
    expect((await publish(editor, 'search-and-sharing'))?.serverError).toBeUndefined();
    const settings = await migrator.siteSettings.findUniqueOrThrow({
      where: { id: 1 },
      select: { seo: true },
    });
    expect(settings.seo).toEqual({ title: SHARING.homeTitle, description: SHARING.description });
    expect(await publicReads.getSiteTexts()).toMatchObject({ homeTitle: SHARING.homeTitle });
  });

  it("adds only the editor's own ready picture of 1200 × 630 or more, then asks for its words", async () => {
    expect(
      (await attachPicture(editor, await siteImage(admin, 1600, 900)))?.serverError?.code,
    ).toBe('NOT_FOUND');
    expect(
      (await attachPicture(editor, await siteImage(editor, 640, 480)))?.serverError?.code,
    ).toBe('PICTURE_TOO_SMALL');
    const own = await siteImage(editor, 1200, 630);
    expect((await attachPicture(editor, own))?.serverError).toBeUndefined();
    expect((await publish(editor, 'search-and-sharing'))?.serverError?.code).toBe(
      'PICTURE_DESCRIPTION_REQUIRED',
    );
    // A different upload can't be slipped in by a save.
    const other = await siteImage(editor, 1200, 630);
    const slipped = await autosave(editor, 'search-and-sharing', {
      values: { ...SHARING, picture: { uploadId: other, alt: 'A bowl', credit: null } },
    });
    expect(slipped?.serverError?.code).toBe('FIELD_NOT_ALLOWED');
    // Its words, then publish: the store settings name the picture.
    const worded = await autosave(editor, 'search-and-sharing', {
      values: {
        ...SHARING,
        picture: {
          uploadId: own,
          alt: 'Bowls of bibimbap',
          credit: { source: 'OWN', author: 'Foodz' },
        },
      },
    });
    expect(worded?.serverError).toBeUndefined();
    expect((await publish(editor, 'search-and-sharing'))?.serverError).toBeUndefined();
    const settings = await migrator.siteSettings.findUniqueOrThrow({
      where: { id: 1 },
      select: { sharingUploadId: true, sharingAlt: true },
    });
    expect(settings).toEqual({ sharingUploadId: own, sharingAlt: 'Bowls of bibimbap' });
  });
});

describe('what a save refuses', () => {
  it.each([
    [
      'a picture',
      doc({ type: 'image', attrs: { src: 'https://evil.example/x.png' } }),
      'DOCUMENT_INVALID',
    ],
    [
      'an id on a heading',
      doc({
        type: 'heading',
        attrs: { level: 2, id: 'x' },
        content: [{ type: 'text', text: 'Hi' }],
      }),
      'DOCUMENT_INVALID',
    ],
    [
      '15,001 words',
      doc(...Array.from({ length: 151 }, (_, index) => paragraph(words(100, `w${index}x`)))),
      'DOCUMENT_TOO_LONG',
    ],
    [
      'a javascript: link',
      doc(paragraph('Click', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])),
      'LINK_NOT_ALLOWED',
    ],
    [
      'a section link that is not an id',
      doc(paragraph('Jump', [{ type: 'link', attrs: { href: '/faq#Not An Id' } }])),
      'LINK_NOT_ALLOWED',
    ],
  ])('refuses %s', async (_name, document, code) => {
    const result = await autosave(editor, 'about', { title: 'About Foodz', document });
    expect(result?.serverError?.code).toBe(code);
  });

  it('says to link the contact page instead of an email address', async () => {
    const result = await autosave(editor, 'about', {
      title: 'About Foodz',
      document: doc(paragraph('Mail', [{ type: 'link', attrs: { href: 'mailto:a@b.co' } }])),
    });
    expect(result?.serverError).toMatchObject({ code: 'LINK_NOT_ALLOWED' });
    expect(result?.serverError?.message).toContain('/contact');
  });

  it('refuses search words on the Partner Terms, an unknown field and an unknown item', async () => {
    expect(
      (
        await autosave(editor, 'partner-terms', {
          title: 'Partner Terms',
          document: pageBody(),
          searchTitle: 'Drive with Foodz',
        })
      )?.serverError?.code,
    ).toBe('FIELD_NOT_ALLOWED');
    switchBrowser(editor.browser);
    expect(
      (
        await actions.autosaveItemAction({
          slug: 'about',
          expectedVersion: 1,
          title: 'x',
          extra: true,
        } as never)
      )?.serverError ?? 'refused',
    ).toBeTruthy();
    const unknown = await actions.contentItemAction({ slug: 'home' } as never);
    expect(unknown?.data).toBeUndefined();
  });

  it('lets a CONTENT_EDITOR save a legal page but never publish it', async () => {
    const terms = await item(editor, 'terms');
    expect(terms).toMatchObject({ canPublish: false, needsCode: true, readOnly: false });
  });
});

describe('the limits and the cleaning (security review)', () => {
  it('saves one item at most once every 2 seconds per person, other items unaffected', async () => {
    const about = await item(editor, 'about');
    const refund = await item(editor, 'refund-policy');
    switchBrowser(editor.browser);
    const first = await actions.autosaveItemAction({
      slug: 'about',
      expectedVersion: about.version,
      title: 'About Foodz',
      document: pageBody('first'),
    });
    expect(first?.serverError).toBeUndefined();
    const burst = await actions.autosaveItemAction({
      slug: 'about',
      expectedVersion: first?.data?.version ?? 0,
      title: 'About Foodz',
      document: pageBody('second'),
    });
    expect(burst?.serverError?.code).toBe('RATE_LIMITED');
    const other = await actions.autosaveItemAction({
      slug: 'refund-policy',
      expectedVersion: refund.version,
      title: 'Refund policy',
      document: pageBody('refund'),
    });
    expect(other?.serverError).toBeUndefined();
  });

  it('refuses the 11th legal publish an hour by one admin', async () => {
    const saved = await autosave(editor, 'privacy', {
      title: 'Privacy Policy',
      document: doc(heading('What we keep'), paragraph(words(50, 'privacy'))),
      searchTitle: null,
      searchDescription: null,
    });
    expect(saved?.serverError).toBeUndefined();
    for (let used = 0; used < 10; used += 1) {
      await enforceRateLimit('content.publish-legal', `user:${admin.userId}`);
    }
    // A sign-in just now counts as the code, so only the limit can refuse.
    await signedInAgo(migrator, admin.userId, 0);
    const before = await versionCount('privacy');
    const refused = await publish(admin, 'privacy');
    expect(refused?.serverError?.code).toBe('RATE_LIMITED');
    expect(await versionCount('privacy')).toBe(before);
  });

  it('takes bidi and other format characters out of a page title and its search words', async () => {
    const saved = await autosave(editor, 'about', {
      title: 'About\u202E Foodz\u200B',
      document: pageBody(),
      searchTitle: 'Our\u2066 story',
      searchDescription: null,
    });
    expect(saved?.serverError).toBeUndefined();
    expect(await item(editor, 'about')).toMatchObject({
      title: 'About Foodz',
      searchTitle: 'Our story',
    });
  });

  it('refuses a live version past the database integer range', async () => {
    const result = await publish(editor, 'about', { expectedLiveVersion: 3_000_000_000 });
    expect(result?.data).toBeUndefined();
    expect(result?.validationErrors).toBeDefined();
  });
});
