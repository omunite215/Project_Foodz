import 'server-only';
import { Prisma } from '@/server/db/generated/client';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import type { Cuisine } from '@/server/db/enums';

/*
 * The menu admin's data access (F12.5 §4–§5). Every write is a definer function that answers an
 * outcome; reads run as the caller under row-level security with explicit fields. These are the
 * only `menu_items` reads without the "on the menu" rule (§3, H6.3): staff see every dish.
 */

export type Outcome = { outcome: string } & Record<string, unknown>;

const first = (rows: { r: Outcome | null }[]): Outcome => rows[0]?.r ?? { outcome: 'not-found' };

/** The database's clock in the functions' ISO format, read in the same statement (F12 N14). */
const DB_NOW = Prisma.sql`to_char(app_now(), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const withDbNow = (rows: { r: Outcome | null; at: string | null }[]): Outcome => {
  const outcome = first(rows);
  const at = rows[0]?.at;
  return at ? { ...outcome, dbNow: at } : outcome;
};

// ------------------------------------------------------------------ the database functions

export async function saveDish(ctx: DbContext, payload: Record<string, unknown>) {
  return withDbNow(
    await db(ctx)
      .$queryRaw`SELECT app_save_dish(${JSON.stringify(payload)}::jsonb) AS r, ${DB_NOW} AS at`,
  );
}

export async function duplicateDish(
  ctx: DbContext,
  input: { sourceId: string; newId: string; key: string; titles: string[]; slugs: string[] },
) {
  return first(
    await db(ctx)
      .$queryRaw`SELECT app_duplicate_dish(${input.sourceId}::uuid, ${input.newId}::uuid, ${input.key}::uuid, ${input.titles}::text[], ${input.slugs}::text[]) AS r`,
  );
}

export async function changePrice(
  ctx: DbContext,
  input: {
    dishId: string;
    expectedCents: number;
    cents: number;
    stepUp: 'entered' | 'window' | null;
    key: string;
    undoSeconds: number;
  },
) {
  return withDbNow(
    await db(ctx)
      .$queryRaw`SELECT app_change_dish_price(${input.dishId}::uuid, ${input.expectedCents}::integer, ${input.cents}::integer, ${input.stepUp}::text, ${input.key}::uuid, ${input.undoSeconds}::integer) AS r, ${DB_NOW} AS at`,
  );
}

export async function changeState(
  ctx: DbContext,
  input: {
    dishId: string;
    action: 'put-on' | 'hide' | 'put-back';
    payload: Record<string, unknown>;
    key: string;
    undoSeconds: number;
  },
) {
  return withDbNow(
    await db(ctx)
      .$queryRaw`SELECT app_dish_state(${input.dishId}::uuid, ${input.action}, ${JSON.stringify(input.payload)}::jsonb, ${input.key}::uuid, ${input.undoSeconds}::integer) AS r, ${DB_NOW} AS at`,
  );
}

export async function deleteDish(ctx: DbContext, dishId: string, expectedVersion: number) {
  return first(
    await db(ctx)
      .$queryRaw`SELECT app_delete_dish(${dishId}::uuid, ${expectedVersion}::integer) AS r`,
  );
}

export async function saveMenuOrder(
  ctx: DbContext,
  input: { cuisine: Cuisine; ids: string[]; expected: number; key: string; undoSeconds: number },
) {
  return withDbNow(
    await db(ctx)
      .$queryRaw`SELECT app_save_menu_order(${input.cuisine}::"Cuisine", ${input.ids}::uuid[], ${input.expected}::integer, ${input.key}::uuid, ${input.undoSeconds}::integer) AS r, ${DB_NOW} AS at`,
  );
}

export async function undoDish(ctx: DbContext, eventId: string, undoSeconds: number) {
  return withDbNow(
    await db(ctx)
      .$queryRaw`SELECT app_undo_dish(${eventId}::uuid, ${undoSeconds}::integer) AS r, ${DB_NOW} AS at`,
  );
}

/** §5.7's facts: counts, unpaid orders, old addresses and campaigns. Null for non-staff. */
export async function dishFacts(ctx: DbContext, dishId: string): Promise<Outcome | null> {
  const rows = await db(ctx).$queryRaw<{ r: Outcome | null }[]>`
    SELECT app_dish_facts(${dishId}::uuid) AS r`;
  return rows[0]?.r ?? null;
}

/** Orders and favorites per dish, which staff can only count through the definer. */
export async function dishCounts(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { ordered: number; favorites: number }>();
  const rows = await db(ctx).$queryRaw<{ id: string; ordered: number; favorites: number }[]>`
    SELECT id::text AS id, ordered, favorites FROM app_dish_counts(${[...ids]}::uuid[])`;
  return new Map(rows.map((row) => [row.id, { ordered: row.ordered, favorites: row.favorites }]));
}

/** The middle price of the dishes on the menu in a category, the given one left out. */
export async function medianMenuPrice(
  ctx: DbContext,
  cuisine: Cuisine,
  exceptId: string,
): Promise<number | null> {
  const rows = await db(ctx).$queryRaw<{ median: number | null }[]>`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY price_cents)::float8 AS median
    FROM menu_items WHERE on_menu AND cuisine = ${cuisine}::"Cuisine" AND id <> ${exceptId}::uuid`;
  return rows[0]?.median ?? null;
}

/** The database's clock now. */
export async function dbNow(ctx: DbContext): Promise<Date> {
  const rows = await db(ctx).$queryRaw<{ at: string }[]>`SELECT ${DB_NOW} AS at`;
  return new Date(rows[0]?.at ?? Date.now());
}

// ------------------------------------------------------------------ dishes

const dishFields = {
  id: true,
  slug: true,
  title: true,
  description: true,
  cuisine: true,
  priceCents: true,
  prepMinutes: true,
  flavors: true,
  tags: true,
  isSpecial: true,
  isAvailable: true,
  soldOutAt: true,
  soldOutById: true,
  publishedAt: true,
  onMenuSince: true,
  hiddenAt: true,
  hiddenById: true,
  hiddenReason: true,
  onMenu: true,
  version: true,
  position: true,
  ratingAvg: true,
  ratingCount: true,
  createdById: true,
  updatedById: true,
  createdAt: true,
  editedAt: true,
} as const;

export type DishRecord = Prisma.MenuItemGetPayload<{ select: typeof dishFields }>;

/** Every dish, any state (at most 300): the list, the checks and the form's context read them. */
export function findAllDishes(ctx: DbContext): Promise<DishRecord[]> {
  return db(ctx).menuItem.findMany({
    orderBy: [{ cuisine: 'asc' }, { position: 'asc' }, { title: 'asc' }, { id: 'asc' }],
    select: dishFields,
  });
}

export function findDish(ctx: DbContext, id: string): Promise<DishRecord | null> {
  return db(ctx).menuItem.findUnique({ where: { id }, select: dishFields });
}

export function findDishesByIds(ctx: DbContext, ids: readonly string[]): Promise<DishRecord[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return db(ctx).menuItem.findMany({ where: { id: { in: [...ids] } }, select: dishFields });
}

/** The dish whose name is this one without case or accents (H2.3), other than `exceptId`. */
export async function findTitleHolder(ctx: DbContext, title: string, exceptId: string | null) {
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM menu_items
    WHERE lower(foodz_unaccent(title)) = lower(foodz_unaccent(${title}))
      AND (${exceptId}::uuid IS NULL OR id <> ${exceptId}::uuid)
    LIMIT 1`;
  return rows[0]?.id ?? null;
}

/** Who holds an address now, and whose old address it is (§1.4). */
export async function findAddressHolders(ctx: DbContext, slug: string) {
  const current = await db(ctx).menuItem.findUnique({ where: { slug }, select: { id: true } });
  const old = await db(ctx).menuItemOldSlug.findUnique({
    where: { slug },
    select: { menuItemId: true },
  });
  return { currentId: current?.id ?? null, oldOfId: old?.menuItemId ?? null };
}

/** Every address in use, current or old, for a free suggestion ("kimchi-2"). */
export async function takenAddresses(ctx: DbContext): Promise<Set<string>> {
  const current = await db(ctx).menuItem.findMany({ select: { slug: true } });
  const old = await db(ctx).menuItemOldSlug.findMany({ select: { slug: true } });
  return new Set([...current, ...old].map((row) => row.slug));
}

// ------------------------------------------------------------------ photos and addresses

const photoFields = {
  id: true,
  menuItemId: true,
  position: true,
  url: true,
  uploadId: true,
  madeAs: true,
  alt: true,
  decorative: true,
  creditSource: true,
  creditAuthor: true,
  creditAuthorUrl: true,
  creditOriginalUrl: true,
  creditTitle: true,
  creditLicense: true,
  addedById: true,
  addedAt: true,
  removedAt: true,
  removedById: true,
  fileDeletedAt: true,
  upload: { select: { width: true, height: true } },
} as const;

export type PhotoRecord = Prisma.MenuItemPhotoGetPayload<{ select: typeof photoFields }>;

/** Live photos in order, for these dishes. */
export function findLivePhotos(ctx: DbContext, dishIds: readonly string[]): Promise<PhotoRecord[]> {
  if (dishIds.length === 0) return Promise.resolve([]);
  return db(ctx).menuItemPhoto.findMany({
    where: { menuItemId: { in: [...dishIds] }, removedAt: null },
    orderBy: [{ menuItemId: 'asc' }, { position: 'asc' }],
    select: photoFields,
  });
}

export function findPhoto(ctx: DbContext, dishId: string, photoId: string) {
  return db(ctx).menuItemPhoto.findFirst({
    where: { id: photoId, menuItemId: dishId },
    select: photoFields,
  });
}

export function findPhotosByIds(ctx: DbContext, ids: readonly string[]): Promise<PhotoRecord[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return db(ctx).menuItemPhoto.findMany({ where: { id: { in: [...ids] } }, select: photoFields });
}

/** The live photos' count per dish, for the list. */
export async function countLivePhotos(ctx: DbContext) {
  const groups = await db(ctx).menuItemPhoto.groupBy({
    by: ['menuItemId'],
    where: { removedAt: null },
    _count: { id: true },
  });
  return new Map(groups.map((group) => [group.menuItemId, group._count.id]));
}

export function findOldSlugs(ctx: DbContext, dishIds?: readonly string[]) {
  return db(ctx).menuItemOldSlug.findMany({
    where: dishIds ? { menuItemId: { in: [...dishIds] } } : undefined,
    orderBy: [{ replacedAt: 'desc' }, { slug: 'asc' }],
    select: { slug: true, menuItemId: true, replacedAt: true },
  });
}

/** A saver's own fresh uploads, for the `new` photos of a save. */
export function findUploads(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return db(ctx).upload.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, key: true, status: true, shape: true, width: true, height: true },
  });
}

// ------------------------------------------------------------------ history and Undo

const eventFields = {
  id: true,
  menuItemId: true,
  kind: true,
  version: true,
  changes: true,
  stepUp: true,
  source: true,
  actorKind: true,
  actorId: true,
  actorName: true,
  actorRole: true,
  undoUntil: true,
  undoOf: true,
  at: true,
} as const;

export type EventRecord = Prisma.MenuItemEventGetPayload<{ select: typeof eventFields }>;

/** A page of History, newest first, after the (at, id) cursor. */
export function findHistory(
  ctx: DbContext,
  dishId: string,
  after: { at: Date; seq: bigint } | null,
  take: number,
): Promise<(EventRecord & { seq: bigint })[]> {
  return db(ctx).menuItemEvent.findMany({
    where: {
      menuItemId: dishId,
      ...(after && {
        OR: [{ at: { lt: after.at } }, { at: after.at, seq: { lt: after.seq } }],
      }),
    },
    orderBy: [{ at: 'desc' }, { seq: 'desc' }],
    take,
    select: { ...eventFields, seq: true },
  });
}

export function findEvent(ctx: DbContext, id: string): Promise<EventRecord | null> {
  return db(ctx).menuItemEvent.findUnique({ where: { id }, select: eventFields });
}

export function findEventsByIds(ctx: DbContext, ids: readonly string[]): Promise<EventRecord[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return db(ctx).menuItemEvent.findMany({ where: { id: { in: [...ids] } }, select: eventFields });
}

/** The first event a press wrote, found by its key. */
export function findEventByKey(ctx: DbContext, key: string): Promise<EventRecord | null> {
  return db(ctx).menuItemEvent.findUnique({ where: { idempotencyKey: key }, select: eventFields });
}

/**
 * Whether a hide's "No, cancel them now" still stands for one order (security S5): the hide
 * named it among the orders to cancel and wasn't undone, the dish is still off the menu, and the
 * order still holds the dish and waits for payment.
 */
export async function hideStillCancels(
  ctx: DbContext,
  input: { eventId: string; dishId: string; orderId: string },
): Promise<boolean> {
  const rows = await db(ctx).$queryRaw<{ ok: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM menu_item_events e
      JOIN menu_items m ON m.id = e.menu_item_id
      WHERE e.id = ${input.eventId}::uuid AND e.kind = 'hidden'
        AND e.menu_item_id = ${input.dishId}::uuid
        AND e.changes -> 'cancelledOrders' @> jsonb_build_array(jsonb_build_object('id', ${input.orderId}::text))
        AND NOT m.on_menu
        AND NOT EXISTS (SELECT 1 FROM menu_item_events u WHERE u.undo_of = e.id)
        AND EXISTS (
          SELECT 1 FROM orders o JOIN order_items oi ON oi.order_id = o.id
          WHERE o.id = ${input.orderId}::uuid AND o.status = 'PENDING_PAYMENT'
            AND oi.menu_item_id = e.menu_item_id)
    ) AS ok`;
  return rows[0]?.ok === true;
}

/** Each dish's newest staff event since `since` (A121.4's "Changed by … just now"). */
export async function recentChanges(ctx: DbContext, since: Date) {
  const rows = await db(ctx).$queryRaw<
    { menu_item_id: string; actor_id: string | null; actor_name: string; at: Date }[]
  >`
    SELECT DISTINCT ON (menu_item_id) menu_item_id::text AS menu_item_id, actor_id::text AS actor_id,
      actor_name, at
    FROM menu_item_events
    WHERE at >= ${since} AND actor_kind = 'staff'
    ORDER BY menu_item_id, seq DESC`;
  return new Map(rows.map((row) => [row.menu_item_id, row]));
}

/** The viewer's own steps still inside their Undo window and not undone, newest first. */
export function openUndos(ctx: DbContext, userId: string, now: Date, dishIds?: readonly string[]) {
  return db(ctx).menuItemEvent.findMany({
    where: {
      actorId: userId,
      undoUntil: { gte: now },
      undoneBy: null,
      ...(dishIds && { menuItemId: { in: [...dishIds] } }),
    },
    orderBy: [{ at: 'desc' }, { seq: 'desc' }],
    select: eventFields,
  });
}

/** Who wrote each dish's latest content version, for a stale save's words. */
export function lastContentEvent(ctx: DbContext, dishId: string) {
  return db(ctx).menuItemEvent.findFirst({
    where: {
      menuItemId: dishId,
      kind: { in: ['created', 'duplicated', 'saved', 'seeded', 'undone'] },
    },
    // Insertion order: writes to one dish queue on its version, and the database clock can step back.
    orderBy: { seq: 'desc' },
    select: eventFields,
  });
}

/** What changed a dish's content after `version` (STALE_VERSION's fields). */
export function contentEventsSince(ctx: DbContext, dishId: string, version: number) {
  return db(ctx).menuItemEvent.findMany({
    where: {
      menuItemId: dishId,
      version: { gt: version },
      kind: {
        in: [
          'saved',
          'address-changed',
          'photo-added',
          'photo-removed',
          'photo-restored',
          'photo-cover',
          'undone',
        ],
      },
    },
    orderBy: [{ at: 'asc' }, { id: 'asc' }],
    select: { kind: true, changes: true },
  });
}

// ------------------------------------------------------------------ tabs

export function findMenuOrders(ctx: DbContext) {
  return db(ctx).menuOrder.findMany({
    orderBy: { cuisine: 'asc' },
    select: { cuisine: true, version: true, updatedById: true, updatedAt: true },
  });
}

/** The latest tab-order save of a cuisine: one `moved` row of it. */
export function lastOrderSave(ctx: DbContext, cuisine: Cuisine) {
  return db(ctx).menuItemEvent.findFirst({
    where: { kind: 'moved', changes: { path: ['cuisine'], equals: cuisine } },
    // Insertion order: writes to one dish queue on its version, and the database clock can step back.
    orderBy: { seq: 'desc' },
    select: eventFields,
  });
}

// ------------------------------------------------------------------ names

/** The orders among `ids` the caller may read: row-level security decides. */
export async function readableOrderIds(
  ctx: DbContext,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db(ctx).order.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

/** Staff names, masked for the demo admin by the definer (F12's `app_staff_names`). */
export async function staffNames(ctx: DbContext, ids: readonly (string | null)[]) {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map<string, string>();
  const rows = await db(ctx).$queryRaw<{ id: string; name: string }[]>`
    SELECT id::text AS id, name FROM app_staff_names(${unique}::uuid[])`;
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Staff roles for the kitchen's "(Kitchen)", read through the same names function's rule. */
export async function staffRoles(ctx: DbContext, ids: readonly (string | null)[]) {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map<string, string>();
  const rows = await db(ctx).$queryRaw<{ id: string; role: string }[]>`
    SELECT u.id::text AS id, u.role
    FROM users u JOIN app_staff_names(${unique}::uuid[]) n ON n.id = u.id`;
  return new Map(rows.map((row) => [row.id, row.role]));
}

// ------------------------------------------------------------------ search (§5.1)

/**
 * The dishes a staff search finds, any state: the name or the address as a substring without
 * case or accents, an old address as a substring, or the description's words through the
 * search document. Every value is a bound parameter; nothing becomes a pattern.
 */
export function searchDishes(
  ctx: DbContext,
  q: string,
  terms: { query: string; head: string; prefix: string | null },
) {
  return db(ctx).$queryRaw<{ id: string; old_slug: string | null }[]>`
    WITH needle AS (SELECT lower(foodz_unaccent(${q})) AS n),
    q AS (
      SELECT websearch_to_tsquery('public.foodz_search', ${terms.query}) AS whole,
        CASE WHEN ${terms.prefix}::text IS NULL THEN ''::tsquery
          ELSE websearch_to_tsquery('public.foodz_search', ${terms.head})
            && to_tsquery('public.foodz_search', ${terms.prefix}::text) END AS started
    )
    SELECT m.id::text AS id,
      (SELECT o.slug FROM menu_item_old_slugs o, needle
        WHERE o.menu_item_id = m.id AND strpos(o.slug, needle.n) > 0
          AND strpos(lower(foodz_unaccent(m.title)), needle.n) = 0 AND strpos(m.slug, needle.n) = 0
        ORDER BY o.replaced_at DESC LIMIT 1) AS old_slug
    FROM menu_items m, needle, q
    WHERE strpos(lower(foodz_unaccent(m.title)), needle.n) > 0
      OR strpos(m.slug, needle.n) > 0
      OR EXISTS (SELECT 1 FROM menu_item_old_slugs o WHERE o.menu_item_id = m.id AND strpos(o.slug, needle.n) > 0)
      OR (numnode(q.whole) > 0 AND m.search_vector @@ q.whole)
      OR (numnode(q.started) > 0 AND m.search_vector @@ q.started)`;
}

/** "Did you mean Bulgogi?": the closest name by trigrams over every dish (A122.4, F3's measure). */
export async function similarTitle(ctx: DbContext, q: string): Promise<string | null> {
  const rows = await db(ctx).$queryRaw<{ title: string }[]>`
    SELECT title FROM menu_items
    WHERE word_similarity(foodz_unaccent(${q}), foodz_unaccent(title)) >= 0.4
    ORDER BY word_similarity(foodz_unaccent(${q}), foodz_unaccent(title)) DESC, title
    LIMIT 1`;
  return rows[0]?.title ?? null;
}
