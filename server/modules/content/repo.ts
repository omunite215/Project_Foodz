import 'server-only';
import { Prisma } from '@/server/db/generated/client';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';

/*
 * Site content (F15). Customers, partners and guests read the two public views
 * (`content_public_items`, `content_public_versions`): the tables answer staff only. Staff read
 * the tables under row-level security, the demo admin reads `app_content_item_states()` and the
 * versions, and every write is a definer function that checks the caller again.
 */

export interface PublicItemRow {
  slug: string;
  kind: string;
  version: number;
  title: string;
  content: unknown;
  search_title: string | null;
  search_description: string | null;
  published_at: Date;
  first_published_at: Date;
}

/** The live version of one item, or null when it has none. */
export async function findPublicItem(ctx: DbContext, slug: string): Promise<PublicItemRow | null> {
  const rows = await db(ctx).$queryRaw<PublicItemRow[]>`
    SELECT slug, kind, version, title, content, search_title, search_description, published_at,
      first_published_at
    FROM content_public_items WHERE slug = ${slug}`;
  return rows[0] ?? null;
}

/** The live versions of several items in one query (a transaction runs one query at a time). */
export function findPublicItems(ctx: DbContext, slugs: readonly string[]) {
  return db(ctx).$queryRaw<PublicItemRow[]>`
    SELECT slug, kind, version, title, content, search_title, search_description, published_at,
      first_published_at
    FROM content_public_items WHERE slug = ANY(${[...slugs]}::text[])`;
}

export async function findPublishedVersion(ctx: DbContext, slug: string) {
  const rows = await db(ctx).$queryRaw<{ version: number }[]>`
    SELECT version FROM content_public_items WHERE slug = ${slug}`;
  return rows[0]?.version ?? null;
}

/** Every live page's address facts, for the sitemap. */
export function listPublicPages(ctx: DbContext) {
  return db(ctx).$queryRaw<{ slug: string; published_at: Date }[]>`
    SELECT slug, published_at FROM content_public_items WHERE kind = 'PAGE'`;
}

// ------------------------------------------------------------------ staff reads

export interface ItemRow {
  slug: string;
  kind: string;
  title: string;
  working_copy: unknown;
  search_title: string | null;
  search_description: string | null;
  version: number;
  has_changes: boolean;
  restored_from: number | null;
  updated_at: Date;
  updated_by: string | null;
  live_version: number | null;
  live_title: string | null;
  live_content: unknown;
  live_search_title: string | null;
  live_search_description: string | null;
  published_at: Date | null;
  published_by: string | null;
}

const ITEM_COLUMNS = Prisma.sql`
  p.slug, p.kind, p.title, p.working_copy, p.search_title, p.search_description, p.version,
  p.has_changes, p.restored_from, p.updated_at, p.updated_by::text AS updated_by,
  v.version AS live_version, v.title AS live_title, v.content AS live_content,
  v.search_title AS live_search_title, v.search_description AS live_search_description,
  v.published_at, v.published_by_id::text AS published_by`;

/** Every item with its working copy (non-demo CONTENT_EDITOR and ADMIN, under RLS). */
export function listItems(ctx: DbContext) {
  return db(ctx).$queryRaw<ItemRow[]>`
    SELECT ${ITEM_COLUMNS}
    FROM content_pages p LEFT JOIN content_versions v ON v.id = p.published_version_id`;
}

export async function findItem(ctx: DbContext, slug: string): Promise<ItemRow | null> {
  const rows = await db(ctx).$queryRaw<ItemRow[]>`
    SELECT ${ITEM_COLUMNS}
    FROM content_pages p LEFT JOIN content_versions v ON v.id = p.published_version_id
    WHERE p.slug = ${slug}`;
  return rows[0] ?? null;
}

export interface ItemStateRow {
  slug: string;
  kind: string;
  /** The live title; null when the item has no live version (never the draft's). */
  title: string | null;
  has_live: boolean;
  has_changes: boolean;
  live_version: number | null;
  published_at: Date | null;
  updated_at: Date;
}

/** The list without working copies, for the demo admin. */
export function itemStates(ctx: DbContext) {
  return db(ctx).$queryRaw<ItemStateRow[]>`SELECT * FROM app_content_item_states()`;
}

export interface VersionRow {
  version: number;
  title: string;
  content: unknown;
  search_title: string | null;
  search_description: string | null;
  published_at: Date;
  published_by: string | null;
  how: string;
  word_count: number | null;
  restored_from: number | null;
}

/**
 * An item's versions, newest first. The view finds them by slug (the demo admin reads no item
 * row); the table's policy decides who reads them: staff and the demo admin.
 */
export function listVersions(ctx: DbContext, slug: string) {
  return db(ctx).$queryRaw<VersionRow[]>`
    SELECT v.version, v.title, v.content, v.search_title, v.search_description, v.published_at,
      v.published_by_id::text AS published_by, v.how, v.word_count, v.restored_from
    FROM content_public_versions pv JOIN content_versions v ON v.id = pv.id
    WHERE pv.slug = ${slug}
    ORDER BY v.version DESC LIMIT 100`;
}

/** Staff names by id, masked for the demo admin (F12's `app_staff_names`). */
export async function staffNames(ctx: DbContext, ids: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const rows = await db(ctx).$queryRaw<{ id: string; name: string }[]>`
    SELECT id::text AS id, name FROM app_staff_names(${wanted}::uuid[])`;
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** A ready SITE_IMAGE upload's public key and size, for the sharing picture. */
export async function findSharingUpload(ctx: DbContext, uploadId: string) {
  const rows = await db(ctx).$queryRaw<
    { key: string; width: number | null; height: number | null; status: string }[]
  >`SELECT key, width, height, status::text AS status FROM uploads
    WHERE id = ${uploadId}::uuid AND purpose = 'SITE_IMAGE'`;
  return rows[0] ?? null;
}

// ------------------------------------------------------------------ writes (definer functions)

export type Outcome = { outcome: string; [key: string]: unknown };

async function call(ctx: DbContext, query: Prisma.Sql): Promise<Outcome> {
  const rows = await db(ctx).$queryRaw<{ r: Outcome }[]>(query);
  return rows[0]?.r ?? { outcome: 'not-found' };
}

export function save(
  ctx: DbContext,
  input: {
    slug: string;
    expectedVersion: number;
    title: string | null;
    copy: unknown;
    searchTitle: string | null;
    searchDescription: string | null;
  },
) {
  return call(
    ctx,
    Prisma.sql`SELECT app_content_save(${input.slug}, ${input.expectedVersion}, ${input.title},
      ${JSON.stringify(input.copy)}::jsonb, ${input.searchTitle}, ${input.searchDescription}) AS r`,
  );
}

/** A publish already made with this key: its item, version and how (a replay answers it). */
export async function findPublishedByKey(ctx: DbContext, key: string) {
  const rows = await db(ctx).$queryRaw<{ slug: string; version: number; how: string }[]>`
    SELECT p.slug, v.version, v.how FROM content_versions v
    JOIN content_pages p ON p.id = v.page_id
    WHERE v.idempotency_key = ${key}::uuid`;
  return rows[0] ?? null;
}

export function publish(
  ctx: DbContext,
  input: {
    slug: string;
    expectedVersion: number;
    expectedLiveVersion: number | null;
    idempotencyKey: string;
    words: number | null;
    settings: Record<string, unknown> | null;
  },
) {
  return call(
    ctx,
    Prisma.sql`SELECT app_content_publish(${input.slug}, ${input.expectedVersion},
      ${input.expectedLiveVersion}::integer, ${input.idempotencyKey}::uuid, ${input.words}::integer,
      ${input.settings === null ? null : JSON.stringify(input.settings)}::jsonb) AS r`,
  );
}

export function discard(ctx: DbContext, slug: string, expectedVersion: number) {
  return call(ctx, Prisma.sql`SELECT app_content_discard(${slug}, ${expectedVersion}) AS r`);
}

export function restore(ctx: DbContext, slug: string, expectedVersion: number, version: number) {
  return call(
    ctx,
    Prisma.sql`SELECT app_content_restore(${slug}, ${expectedVersion}, ${version}) AS r`,
  );
}

export function attachPicture(ctx: DbContext, expectedVersion: number, uploadId: string) {
  return call(
    ctx,
    Prisma.sql`SELECT app_content_attach_picture(${expectedVersion}, ${uploadId}::uuid) AS r`,
  );
}
