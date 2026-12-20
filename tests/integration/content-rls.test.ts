import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { db } from '@/server/db/client';
import { type Actor, runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders } from './support/browser';
import {
  doc,
  ensureLive,
  paragraph,
  restoreContent,
  snapshotContent,
  words,
} from './support/content';
import { type StaffMember, staffMember } from './support/staff';

/*
 * F15's tables at the database, with the services bypassed (brief §7, C L1157-1158): raw reads
 * as every role, the public views' columns, the writes foodz_app no longer has, the history
 * that can't change even for the owner, and each definer function called directly with values
 * the service would never send. Then the anonymous readers that moved to the views.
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

const publicReads = await import('@/server/modules/content/public');

let migrator: PrismaClient;
let readonly: PrismaClient;
let snapshot: Awaited<ReturnType<typeof snapshotContent>>;
let customer: StaffMember;
let partner: StaffMember;
let kitchen: StaffMember;
let support: StaffMember;
let editor: StaffMember;
let admin: StaffMember;
let demoAdmin: StaffMember;

const anonymous: Actor = { kind: 'anonymous' };
const system: Actor = { kind: 'system', reason: 'content rls test' };

const count = (actor: Actor, table: string) =>
  runAs(actor, async (ctx) => {
    const rows = await db(ctx).$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM ${table}`,
    );
    return rows[0]?.n ?? 0;
  });

/** A definer function's answer, called as this actor. */
const call = (actor: Actor, sql: string, ...values: unknown[]) =>
  runAs(actor, async (ctx) => {
    const rows = await db(ctx).$queryRawUnsafe<{ r: { outcome: string; problem?: string } }[]>(
      `SELECT ${sql} AS r`,
      ...values,
    );
    return rows[0]!.r;
  });

/** The SQLSTATE of what the database refused, or 'ok'. */
async function refusal(run: () => Promise<unknown>) {
  try {
    await run();
    return 'ok';
  } catch (error) {
    const text = String(error instanceof Error ? error.message : error);
    if (/permission denied|42501/.test(text)) return 'permission denied';
    return text;
  }
}

async function versionOf(slug: string) {
  const rows = await migrator.$queryRaw<{ version: number }[]>`
    SELECT version FROM content_pages WHERE slug = ${slug}`;
  return rows[0]!.version;
}

const save = (actor: Actor, slug: string, expected: number, title: string | null, copy: unknown) =>
  call(
    actor,
    'app_content_save($1, $2, $3, $4::jsonb, NULL, NULL)',
    slug,
    expected,
    title,
    JSON.stringify(copy),
  );

const publish = (actor: Actor, slug: string, expected: number, live: number, wordCount: number) =>
  call(
    actor,
    'app_content_publish($1, $2, $3, $4::uuid, $5, NULL)',
    slug,
    expected,
    live,
    uuid(),
    wordCount,
  );

const liveOf = async (slug: string) => {
  const rows = await migrator.$queryRaw<{ version: number }[]>`
    SELECT version FROM content_public_items WHERE slug = ${slug}`;
  return rows[0]!.version;
};

const upload = async (owner: StaffMember, width: number, height: number) => {
  const row = await migrator.upload.create({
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
  });
  return row.id;
};

const attach = async (actor: Actor, id: string) =>
  call(
    actor,
    'app_content_attach_picture($1, $2::uuid)',
    await versionOf('search-and-sharing'),
    id,
  );

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  const url = new URL(inject('migratorUrl'));
  url.username = 'foodz_readonly';
  url.password = 'test-readonly';
  readonly = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  snapshot = await snapshotContent(migrator);
  await ensureLive(migrator);

  customer = await staffMember(migrator, 'customer');
  partner = await staffMember(migrator, 'partner');
  kitchen = await staffMember(migrator, 'kitchen');
  support = await staffMember(migrator, 'support');
  editor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  admin = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
});

afterAll(async () => {
  await restoreContent(migrator, snapshot);
  await readonly.$disconnect();
  await migrator.$disconnect();
});

describe('the content tables, read raw as each role', () => {
  it.each([
    ['a guest', () => anonymous],
    ['a customer', () => customer.actor],
    ['a partner', () => partner.actor],
    ['the kitchen', () => kitchen.actor],
    ['support', () => support.actor],
    ['the demo admin', () => demoAdmin.actor],
  ])('gives %s no row of content_pages', async (_name, who) => {
    expect(await count(who(), 'content_pages')).toBe(0);
  });

  it.each([
    ['a guest', () => anonymous],
    ['a customer', () => customer.actor],
    ['a partner', () => partner.actor],
    ['the kitchen', () => kitchen.actor],
    ['support', () => support.actor],
  ])('gives %s no row of content_versions', async (_name, who) => {
    expect(await count(who(), 'content_versions')).toBe(0);
  });

  it('gives the editor, the admin and the system all eight items; the demo admin every version', async () => {
    expect(await count(editor.actor, 'content_pages')).toBe(8);
    expect(await count(admin.actor, 'content_pages')).toBe(8);
    expect(await count(system, 'content_pages')).toBe(8);
    expect(await count(demoAdmin.actor, 'content_versions')).toBeGreaterThanOrEqual(8);
  });

  it('gives everyone the views: eight live items, with no working copy and no staff id', async () => {
    for (const who of [anonymous, customer.actor, partner.actor, kitchen.actor]) {
      expect(await count(who, 'content_public_items')).toBe(8);
      expect(await count(who, 'content_public_versions')).toBeGreaterThanOrEqual(8);
    }
    const columns = await migrator.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_name IN ('content_public_items', 'content_public_versions')`;
    const names = columns.map((row) => row.column_name);
    for (const hidden of ['working_copy', 'published_by_id', 'updated_by', 'idempotency_key']) {
      expect(names).not.toContain(hidden);
    }
  });

  it('gives the read-only role nothing of the pages or the views', async () => {
    for (const table of ['content_pages', 'content_public_items', 'content_public_versions']) {
      expect(await refusal(() => readonly.$queryRawUnsafe(`SELECT 1 FROM ${table} LIMIT 1`))).toBe(
        'permission denied',
      );
    }
  });
});

describe('writes the app role no longer has', () => {
  it.each([
    ['UPDATE content_pages SET title = title'],
    ['DELETE FROM content_pages'],
    ['UPDATE content_versions SET title = title'],
    ['DELETE FROM content_versions'],
    ['UPDATE site_settings SET contact_line = contact_line'],
    [
      `INSERT INTO content_versions (id, page_id, version, title, content)
      SELECT gen_random_uuid(), id, 99, 'x', '{}'::jsonb FROM content_pages LIMIT 1`,
    ],
  ])('refuses "%s" even to the admin', async (sql) => {
    expect(await refusal(() => runAs(admin.actor, (ctx) => db(ctx).$executeRawUnsafe(sql)))).toBe(
      'permission denied',
    );
  });

  it('keeps versions and items even for the table owner', async () => {
    expect(
      await refusal(() => migrator.$executeRaw`UPDATE content_versions SET title = title`),
    ).toBe('permission denied');
    expect(
      await refusal(() => migrator.$executeRaw`DELETE FROM content_pages WHERE slug = 'about'`),
    ).toBe('permission denied');
    expect(
      await refusal(
        () => migrator.$executeRaw`UPDATE content_pages SET slug = 'home' WHERE slug = 'about'`,
      ),
    ).toBe('permission denied');
  });
});

describe('the definer functions, called directly', () => {
  it('refuses everyone but a real editor or admin', async () => {
    const version = await versionOf('about');
    for (const who of [anonymous, customer.actor, kitchen.actor, support.actor]) {
      expect((await save(who, 'about', version, 'About', doc(paragraph('hi')))).outcome).toBe(
        'not-allowed',
      );
    }
    expect((await save(demoAdmin.actor, 'about', version, 'About', doc())).outcome).toBe('demo');
  });

  it('refuses a stale version, an unknown slug, a picture, an id and the wrong shape', async () => {
    const version = await versionOf('about');
    expect((await save(editor.actor, 'about', version - 1, 'About', doc())).outcome).toBe('stale');
    expect((await save(editor.actor, 'home', version, 'About', doc())).outcome).toBe('not-found');
    const picture = doc({ type: 'image', attrs: { src: 'https://evil.example/x.png' } });
    expect(await save(editor.actor, 'about', version, 'About', picture)).toMatchObject({
      outcome: 'invalid',
      problem: 'picture',
    });
    const withId = doc({ type: 'heading', attrs: { level: 2, id: 'x' }, content: [] });
    expect(await save(editor.actor, 'about', version, 'About', withId)).toMatchObject({
      problem: 'shape',
    });
    expect(await save(editor.actor, 'about', version, 'About', [1, 2])).toMatchObject({
      problem: 'shape',
    });
    expect(
      await save(editor.actor, 'about', version, 'About', { type: 'doc', content: [], extra: 1 }),
    ).toMatchObject({ problem: 'shape' });
    expect(
      await save(editor.actor, 'contact-and-footer', await versionOf('contact-and-footer'), null, {
        phone: '1',
      }),
    ).toMatchObject({ problem: 'keys' });
  });

  it('refuses search words on the Partner Terms and a new picture by save', async () => {
    const terms = await call(
      editor.actor,
      "app_content_save('partner-terms', $1, 'Partner Terms', $2::jsonb, 'Search', NULL)",
      await versionOf('partner-terms'),
      JSON.stringify(doc(paragraph(words(40)))),
    );
    expect(terms).toMatchObject({ outcome: 'invalid', problem: 'search' });
    const sharing = await save(
      editor.actor,
      'search-and-sharing',
      await versionOf('search-and-sharing'),
      null,
      {
        homeTitle: 'Foodz delivery',
        description: 'x',
        picture: { uploadId: uuid(), alt: '', credit: null },
      },
    );
    expect(sharing).toMatchObject({ outcome: 'invalid', problem: 'picture' });
  });

  it('lets only an admin publish a legal page, and only with 30 to 15,000 words', async () => {
    expect(
      (await publish(editor.actor, 'terms', await versionOf('terms'), await liveOf('terms'), 40))
        .outcome,
    ).toBe('admin-only');
    // Nothing waiting on About: "nothing", whatever the word count says.
    expect(
      (await publish(editor.actor, 'about', await versionOf('about'), await liveOf('about'), 40))
        .outcome,
    ).toBe('nothing');
    const version = await versionOf('about');
    expect(
      (await save(editor.actor, 'about', version, 'About Foodz', doc(paragraph(words(5))))).outcome,
    ).toBe('done');
    expect(
      await publish(editor.actor, 'about', version + 1, await liveOf('about'), 5),
    ).toMatchObject({ outcome: 'invalid', problem: 'words' });
    expect(
      await publish(editor.actor, 'about', version + 1, await liveOf('about'), 15_001),
    ).toMatchObject({ outcome: 'invalid', problem: 'words' });
    expect(
      (await publish(editor.actor, 'about', version + 1, (await liveOf('about')) - 1, 40)).outcome,
    ).toBe('stale');
  });

  it('refuses contact settings that are not a US phone or a lowercase email', async () => {
    const version = await versionOf('contact-and-footer');
    const copy = {
      phone: '+44 20 7946 0000',
      email: 'Hello@Foodz.Example',
      contactLine: 'Questions about an order or catering? Write to us and we reply the same day.',
      hoursNote: null,
      footerLine: 'Korean, Thai and Vietnamese food, cooked to order in Boston.',
    };
    expect((await save(editor.actor, 'contact-and-footer', version, null, copy)).outcome).toBe(
      'done',
    );
    const rows = await migrator.$queryRaw<{ version: number }[]>`
      SELECT version FROM content_public_items WHERE slug = 'contact-and-footer'`;
    const settings = {
      contactPhone: '+442079460000',
      contactEmail: 'Hello@Foodz.Example',
      contactLine: copy.contactLine,
      hoursNote: null,
      footerLine: copy.footerLine,
    };
    const answer = await call(
      editor.actor,
      "app_content_publish('contact-and-footer', $1, $2, $3::uuid, NULL, $4::jsonb)",
      version + 1,
      rows[0]!.version,
      uuid(),
      JSON.stringify(settings),
    );
    expect(answer).toMatchObject({ outcome: 'invalid', problem: 'settings' });
  });

  it("refuses another person's upload and a picture under 1200 × 630", async () => {
    expect((await attach(editor.actor, await upload(admin, 1600, 900))).outcome).toBe('not-found');
    expect(await attach(editor.actor, await upload(editor, 800, 600))).toMatchObject({
      outcome: 'too-small',
      width: 800,
      height: 600,
    });
    expect((await attach(editor.actor, await upload(editor, 1200, 630))).outcome).toBe('done');
  });
});

describe('the anonymous readers, through the views', () => {
  it('reads the Terms, its version, the public pages and the sitemap list without a session', async () => {
    const terms = await publicReads.getLegalPage('terms');
    expect(terms?.slug).toBe('terms');
    expect(await publicReads.currentTermsVersion()).toBe(terms?.version);
    const faq = await publicReads.getPublicPage('faq');
    expect(faq?.blocks.length).toBeGreaterThan(0);
    expect(faq?.headings[0]?.id).toMatch(/^[a-z0-9-]+$/);
    const listed = await publicReads.listPublicPages();
    expect(listed.map((row) => row.slug).toSorted()).toEqual([
      'about',
      'faq',
      'partner-terms',
      'privacy',
      'refund-policy',
      'terms',
    ]);
  });

  it('reads nothing of a page that has no live version', async () => {
    expect(await publicReads.getLegalPage('nope')).toBeNull();
  });
});

/** A site text's publish as the editor, with the store settings the caller claims. */
const settingsCall = (slug: string, version: number, live: number, settings: unknown) =>
  call(
    editor.actor,
    'app_content_publish($1, $2, $3, $4::uuid, NULL, $5::jsonb)',
    slug,
    version,
    live,
    uuid(),
    JSON.stringify(settings),
  );

describe('what a publish writes to the store settings (security review)', () => {
  it('refuses contact settings that differ from the working copy, then takes the matching ones', async () => {
    const version = await versionOf('contact-and-footer');
    const copy = {
      phone: '(617) 555-0123',
      email: 'help@foodz.example',
      contactLine: 'Questions about an order or catering? Write to us and we reply within a day.',
      hoursNote: null,
      footerLine: 'Korean, Thai and Vietnamese food, cooked to order in Boston.',
    };
    expect((await save(editor.actor, 'contact-and-footer', version, null, copy)).outcome).toBe(
      'done',
    );
    const live = await liveOf('contact-and-footer');
    const matching = {
      contactPhone: '+16175550123',
      contactEmail: copy.email,
      contactLine: copy.contactLine,
      hoursNote: null,
      footerLine: copy.footerLine,
    };
    for (const swapped of [
      { contactEmail: 'replies@attacker.example' },
      { contactPhone: '+16175550999' },
      { contactLine: 'A different line that is long enough to pass the length rule.' },
      { footerLine: 'A footer line nobody saved in the editor.' },
      { hoursNote: 'Closed on Mondays' },
    ]) {
      expect(
        await settingsCall('contact-and-footer', version + 1, live, { ...matching, ...swapped }),
      ).toMatchObject({ outcome: 'invalid', problem: 'settings' });
    }
    expect((await settingsCall('contact-and-footer', version + 1, live, matching)).outcome).toBe(
      'done',
    );
    const settings = await migrator.siteSettings.findUniqueOrThrow({
      where: { id: 1 },
      select: { contactPhone: true, contactEmail: true },
    });
    expect(settings).toEqual({ contactPhone: '+16175550123', contactEmail: copy.email });
  });

  it('refuses search settings that differ from the working copy', async () => {
    const version = await versionOf('search-and-sharing');
    const copy = {
      homeTitle: 'Foodz: Korean, Thai and Vietnamese',
      description:
        'Korean, Thai and Vietnamese dishes cooked to order and delivered hot across Boston.',
      picture: null,
    };
    expect((await save(editor.actor, 'search-and-sharing', version, null, copy)).outcome).toBe(
      'done',
    );
    const live = await liveOf('search-and-sharing');
    const matching = {
      seoTitle: copy.homeTitle,
      seoDescription: copy.description,
      sharingUploadId: null,
      sharingAlt: null,
      sharingCredit: null,
    };
    for (const swapped of [
      { seoTitle: 'Cheap pills, best prices' },
      { sharingUploadId: await upload(editor, 1200, 630) },
      { sharingAlt: 'Something nobody saved' },
      { sharingCredit: { source: 'OWN', author: 'Someone' } },
    ]) {
      expect(
        await settingsCall('search-and-sharing', version + 1, live, { ...matching, ...swapped }),
      ).toMatchObject({ outcome: 'invalid', problem: 'settings' });
    }
    expect((await settingsCall('search-and-sharing', version + 1, live, matching)).outcome).toBe(
      'done',
    );
  });

  it('gives the demo admin the live title only, never a draft title', async () => {
    type StateRow = { slug: string; title: string | null; has_live: boolean };
    class Rollback extends Error {
      constructor(readonly rows: StateRow[]) {
        super('rollback');
      }
    }
    const rows = await migrator
      .$transaction(async (tx) => {
        // About as a fresh database has it: a working copy with its own title and nothing live.
        await tx.$executeRaw`UPDATE content_pages SET published_version_id = NULL,
          title = 'Draft title nobody published' WHERE slug = 'about'`;
        await tx.$executeRaw`SELECT set_config('app.role', 'admin', true),
          set_config('app.user_id', ${demoAdmin.userId}, true), set_config('app.is_demo', 'true', true)`;
        throw new Rollback(
          await tx.$queryRaw<
            StateRow[]
          >`SELECT slug, title, has_live FROM app_content_item_states()`,
        );
      })
      .catch((error: unknown) => {
        if (error instanceof Rollback) return error.rows;
        throw error;
      });
    expect(rows).toHaveLength(8);
    expect(rows.find((row) => row.slug === 'about')).toEqual({
      slug: 'about',
      title: null,
      has_live: false,
    });
    expect(rows.some((row) => row.title === 'Draft title nobody published')).toBe(false);
  });
});
