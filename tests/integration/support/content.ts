import type { PrismaClient } from '@/server/db/generated/client';

/*
 * F15 fixtures: the eight content items are shared by every suite on the test database, so a
 * suite that publishes takes a snapshot first and puts every row back after (versions are
 * insert-only, so the extra ones are removed with the seed's clearing switch on).
 */

export const words = (count: number, word = 'broth') =>
  Array.from({ length: count }, (_, index) => `${word}${index}`).join(' ');

export const doc = (...content: unknown[]) => ({ type: 'doc', content });
export const paragraph = (text: string, marks?: unknown[]) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
});
export const heading = (text: string, level: 2 | 3 = 2) => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
});

/** A page body that passes every publish check: a heading and 40 words. */
export const pageBody = (word = 'broth') =>
  doc(heading('How it works'), paragraph(words(40, word)));

export const CONTACT = {
  phone: '(617) 555-0199',
  email: 'Hello@Foodz.Example',
  contactLine: 'Questions about an order or catering? Write to us and we reply the same day.',
  hoursNote: null,
  footerLine: 'Korean, Thai and Vietnamese food, cooked to order in Boston.',
};

export const SHARING = {
  homeTitle: 'Foodz: Korean, Thai and Vietnamese delivery',
  description:
    'Order Korean, Thai and Vietnamese dishes cooked to order and delivered hot across Boston.',
  picture: null,
};

interface Snapshot {
  pages: Record<string, unknown>[];
  versionIds: string[];
  settings: Record<string, unknown>[];
}

/** Every content row and the store settings' content columns, as they are now. */
export async function snapshotContent(migrator: PrismaClient): Promise<Snapshot> {
  const pages = await migrator.$queryRaw<Record<string, unknown>[]>`
    SELECT id, title, working_copy, search_title, search_description, version, has_changes,
      restored_from, published_version_id, updated_by, updated_at FROM content_pages`;
  const versions = await migrator.$queryRaw<{ id: string }[]>`SELECT id FROM content_versions`;
  const settings = await migrator.$queryRaw<Record<string, unknown>[]>`
    SELECT contact_phone, contact_email, contact_line, hours_note, footer_line, seo,
      sharing_upload_id, sharing_alt, sharing_credit FROM site_settings WHERE id = 1`;
  return { pages, versionIds: versions.map((row) => row.id), settings };
}

/** Puts the snapshot back: page rows, the store settings, and no version made since. */
export async function restoreContent(migrator: PrismaClient, snapshot: Snapshot) {
  await migrator.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`;
    for (const page of snapshot.pages) {
      await tx.$executeRaw`UPDATE content_pages SET title = ${page.title},
        working_copy = ${JSON.stringify(page.working_copy)}::jsonb,
        search_title = ${page.search_title}, search_description = ${page.search_description},
        version = ${page.version}, has_changes = ${page.has_changes},
        restored_from = ${page.restored_from},
        published_version_id = ${page.published_version_id}::uuid,
        updated_by = ${page.updated_by}::uuid, updated_at = ${page.updated_at}
        WHERE id = ${page.id}::uuid`;
    }
    await tx.$executeRaw`DELETE FROM content_versions WHERE NOT (id = ANY(${snapshot.versionIds}::uuid[]))`;
    const settings = snapshot.settings[0];
    if (settings) {
      await tx.$executeRaw`UPDATE site_settings SET contact_phone = ${settings.contact_phone},
        contact_email = ${settings.contact_email}, contact_line = ${settings.contact_line},
        hours_note = ${settings.hours_note}, footer_line = ${settings.footer_line},
        seo = ${JSON.stringify(settings.seo)}::jsonb,
        sharing_upload_id = ${settings.sharing_upload_id}::uuid,
        sharing_alt = ${settings.sharing_alt},
        sharing_credit = ${settings.sharing_credit === null ? null : JSON.stringify(settings.sharing_credit)}::jsonb
        WHERE id = 1`;
    }
  });
}

/**
 * Every item has a live version 1 and a working copy equal to it, written as the table owner
 * (the database a fresh test run starts from has the rows but nothing live).
 */
export async function ensureLive(migrator: PrismaClient) {
  const pages = await migrator.$queryRaw<
    { id: string; slug: string; kind: string; published_version_id: string | null }[]
  >`SELECT id, slug, kind, published_version_id FROM content_pages`;
  for (const page of pages) {
    const content =
      page.kind === 'PAGE'
        ? pageBody(page.slug.replace(/-/g, ''))
        : page.slug === 'contact-and-footer'
          ? { ...CONTACT, phone: '+16175550199', email: 'hello@foodz.example' }
          : SHARING;
    const title = page.kind === 'PAGE' ? `The ${page.slug} page` : page.slug;
    if (!page.published_version_id) {
      await migrator.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO content_versions (id, page_id, title, content, how, word_count)
          VALUES (gen_random_uuid(), ${page.id}::uuid, ${title}, ${JSON.stringify(content)}::jsonb, 'SEED',
            ${page.kind === 'PAGE' ? 42 : null})
          RETURNING id`;
        await tx.$executeRaw`UPDATE content_pages SET published_version_id = ${rows[0]!.id}::uuid
          WHERE id = ${page.id}::uuid`;
      });
    }
    // The working copy matches the live version, with nothing waiting.
    await migrator.$executeRaw`UPDATE content_pages p SET title = v.title,
      working_copy = v.content, search_title = v.search_title,
      search_description = v.search_description, has_changes = false, restored_from = NULL
      FROM content_versions v WHERE v.id = p.published_version_id AND p.id = ${page.id}::uuid`;
  }
}
