import 'server-only';
import { addressProblem, freeAddressSuggestion } from '@/lib/dish-address';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import { Cuisine } from '@/server/db/enums';
import { forbidden, notFound } from '@/server/errors';
import { logger } from '@/server/logger';
import { searchTerms } from '@/server/modules/menu/search';
import { getStoreStatus } from '@/server/modules/menu/service';
import { cleanText, codePoints } from '@/server/modules/promotions/text-input';
import { clockZoneWords, dayWords } from '@/server/modules/promotions/words';
import * as repo from './repo';
import { oneOf, stateOf } from './rules';
import {
  DISH_LIMITS,
  type DishContentView,
  type DishEditorView,
  type DishesPage,
  type DishesQuery,
  type DishFormContext,
  DISH_HISTORY_KINDS,
  type DishHistoryEntry,
  type DishHistoryPage,
  type DishProblem,
  type DishRow,
  type DishState,
  type DishTab,
  type DishUndo,
  type FieldCheck,
  type MenuOrderView,
  type PhotoRestoreView,
  type PhotoView,
  type SaveDishMode,
  USUAL_FLAVORS,
} from './schema';
import {
  actorWords,
  type ActorKind,
  addressFreeWords,
  didYouMeanWords,
  headerLine,
  historyWords,
  lastOrderSaveWords,
  orderSoldOutWords,
  otherTabWords,
  PHOTO_FILE_GONE_WORDS,
  photoRestoreNote,
  positionWords,
  PRICE_LOCKED_WORDS,
  type ProblemFacts,
  problemWords,
  SOLD_OUT_NOTE,
  STATE_WORDS,
  stateSpoken,
} from './text';
import {
  defaultSort,
  dishActions,
  flagsOf,
  hiddenFactsOf,
  hiddenViewOf,
  inTab,
  matchesFix,
  type MenuClock,
  type MenuViewer,
  nameFor,
  photoViewOf,
  problemsOf,
  restorable,
  soldOutFactsOf,
  soldOutViewOf,
  sortDishes,
  type SortFacts,
  undoOf,
} from './views';

/*
 * The menu admin's reads (F12.5 §5). Every one is `menu: read` (ADMIN, CONTENT_EDITOR, the demo
 * admin), runs as the caller, and carries the server's clock. Staff see every dish whatever its
 * state; the storefront's rule (§3) is not applied here.
 */

// ------------------------------------------------------------------ who reads, and when

export function viewerOf(actor: UserActor): MenuViewer {
  const writes = !actor.isDemo;
  return {
    userId: actor.userId,
    isDemo: actor.isDemo,
    canCreate: writes && can(actor.role, { menu: ['create'] }),
    canUpdate: writes && can(actor.role, { menu: ['update'] }),
    canPrice: writes && can(actor.role, { menu: ['update-price'] }),
    canDelete: writes && can(actor.role, { menu: ['delete'] }),
    canSwitch: writes && can(actor.role, { menu: ['read', 'update-availability'] }),
  };
}

export function requireRead(actor: UserActor) {
  if (!can(actor.role, { menu: ['read'] })) throw forbidden();
}

/** The store's zone and today's opening, read before any transaction (the catalog reads its own). */
export async function menuClock(now: Date): Promise<MenuClock> {
  const status = await getStoreStatus(now);
  return {
    zone: status.timeZone,
    todayOpensAt: status.todayOpensAt ? new Date(status.todayOpensAt) : null,
    now,
  };
}

const iso = (at: Date | null) => at?.toISOString() ?? null;

/** How many dishes of each cuisine pass `count`. */
const perCuisine = (count: (cuisine: Cuisine) => number): Record<Cuisine, number> => ({
  KOREAN: count('KOREAN'),
  THAI: count('THAI'),
  VIETNAMESE: count('VIETNAMESE'),
});

const byTitle = (a: { title: string }, b: { title: string }) =>
  a.title.localeCompare(b.title, 'en', { sensitivity: 'base' });

// ------------------------------------------------------------------ rows

interface RowFacts {
  photos: Map<string, repo.PhotoRecord[]>;
  counts: Map<string, { ordered: number; favorites: number }>;
  names: Map<string, string>;
  roles: Map<string, string>;
  recent: Map<string, { actor_id: string | null; actor_name: string; at: Date }>;
  undos: Map<string, DishUndo>;
  /** Each dish on the menu's place in its tab. */
  places: Map<string, number>;
  dbNow: Date;
}

const byTabOrder = (a: repo.DishRecord, b: repo.DishRecord) =>
  a.position - b.position || a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id);

/** Places in each tab from every dish on the menu (A135.3: "3rd in Korean"). */
function placesOf(all: readonly repo.DishRecord[]) {
  const places = new Map<string, number>();
  for (const cuisine of Object.values(Cuisine)) {
    all
      .filter((dish) => dish.onMenu && dish.cuisine === cuisine)
      .toSorted(byTabOrder)
      .forEach((dish, index) => places.set(dish.id, index + 1));
  }
  return places;
}

function groupPhotos(photos: readonly repo.PhotoRecord[]) {
  const byDish = new Map<string, repo.PhotoRecord[]>();
  for (const photo of photos) {
    const list = byDish.get(photo.menuItemId) ?? [];
    list.push(photo);
    byDish.set(photo.menuItemId, list);
  }
  return byDish;
}

/**
 * What rows need besides the dishes. `all` is every dish when the caller has them (the places in
 * each tab); `ids` limits the per-dish reads to the rows asked for.
 */
async function rowFacts(
  ctx: DbContext,
  viewer: MenuViewer,
  dishes: readonly repo.DishRecord[],
  all: readonly repo.DishRecord[],
): Promise<RowFacts> {
  const ids = dishes.map((dish) => dish.id);
  const photos = groupPhotos(await repo.findLivePhotos(ctx, ids));
  const counts = await repo.dishCounts(ctx, ids);
  const names = await repo.staffNames(
    ctx,
    dishes.flatMap((dish) => [dish.soldOutById, dish.hiddenById, dish.updatedById]),
  );
  const roles = await repo.staffRoles(
    ctx,
    dishes.map((dish) => dish.soldOutById),
  );
  const dbNow = await repo.dbNow(ctx);
  const recent = await repo.recentChanges(ctx, new Date(dbNow.getTime() - 60_000));
  const events = viewer.isDemo ? [] : await repo.openUndos(ctx, viewer.userId, dbNow, ids);
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  const undos = new Map<string, DishUndo>();
  for (const event of events) {
    const dish = byId.get(event.menuItemId);
    // A tab's order is undone from the menu order screen, not from a row.
    if (!dish || undos.has(dish.id) || event.kind === 'moved') continue;
    const undo = undoOf(event, { ...dish, state: stateOf(dish) }, dbNow);
    if (undo) undos.set(dish.id, undo);
  }
  return { photos, counts, names, roles, recent, undos, places: placesOf(all), dbNow };
}

function rowOf(
  dish: repo.DishRecord,
  facts: RowFacts,
  viewer: MenuViewer,
  clock: MenuClock,
  matchedOldSlug: string | null,
): DishRow {
  const state = stateOf(dish);
  const photos = facts.photos.get(dish.id) ?? [];
  const soldOut = soldOutViewOf(dish, facts.names, facts.roles, clock);
  const hidden = hiddenViewOf(dish, facts.names, clock);
  const counts = facts.counts.get(dish.id);
  const recent = facts.recent.get(dish.id);
  const place = state === 'on' ? facts.places.get(dish.id) : undefined;
  return {
    id: dish.id,
    title: dish.title,
    slug: dish.slug,
    matchedOldSlug,
    cuisine: dish.cuisine,
    priceCents: dish.priceCents,
    coverUrl: photos[0]?.url ?? null,
    state,
    stateWords: STATE_WORDS[state],
    stateSpoken: stateSpoken(
      state,
      soldOutFactsOf(soldOut),
      hiddenFactsOf(hidden),
      clock.zone,
      clock.now,
    ),
    soldOut,
    hidden,
    isSpecial: dish.isSpecial,
    tags: dish.tags,
    ratingAvg: dish.ratingAvg,
    ratingCount: dish.ratingCount,
    orderedCount: counts?.ordered ?? 0,
    photoCount: photos.length,
    flags: flagsOf({ title: dish.title, state }, photos, soldOut, clock),
    editedBy: editorName(dish.updatedById, facts.names),
    editedAt: dish.editedAt.toISOString(),
    changedJustNow:
      recent && recent.actor_id !== viewer.userId
        ? {
            byName: nameFor(viewer, recent.actor_id, recent.actor_name),
            at: recent.at.toISOString(),
          }
        : null,
    positionWords: place === undefined ? null : positionWords(place, dish.cuisine),
    version: dish.version,
    actions: dishActions(viewer, { state, isAvailable: dish.isAvailable }),
    undo: facts.undos.get(dish.id) ?? null,
  };
}

/** "Taylor Brooks", or "the seed" for a dish no one has edited. */
const editorName = (id: string | null, names: ReadonlyMap<string, string>) =>
  id === null ? 'the seed' : (names.get(id) ?? 'A staff member');

/** Rows for these dishes as they are now, for the write answers (§4). */
export async function rowsIn(
  ctx: DbContext,
  viewer: MenuViewer,
  clock: MenuClock,
  ids: readonly string[],
): Promise<Map<string, DishRow>> {
  const all = await repo.findAllDishes(ctx);
  const wanted = new Set(ids);
  const dishes = all.filter((dish) => wanted.has(dish.id));
  const facts = await rowFacts(ctx, viewer, dishes, all);
  return new Map(dishes.map((dish) => [dish.id, rowOf(dish, facts, viewer, clock, null)]));
}

export async function getDishRows(actor: UserActor, ids: readonly string[], now = new Date()) {
  requireRead(actor);
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  return runAs(actor, (ctx) => rowsIn(ctx, viewer, clock, ids));
}

// ------------------------------------------------------------------ the list (§5.1)

const sortFactsOf = (dish: repo.DishRecord, row: DishRow): SortFacts => ({
  id: dish.id,
  title: dish.title,
  cuisine: dish.cuisine,
  position: dish.position,
  priceCents: dish.priceCents,
  editedAt: dish.editedAt,
  orderedCount: row.orderedCount,
  ratingAvg: row.ratingAvg,
  ratingCount: dish.ratingCount,
  isAvailable: dish.isAvailable,
  soldOutAt: dish.soldOutAt,
});

const OTHER_TABS: readonly DishTab[] = ['on', 'soldout', 'hidden', 'drafts'];

export async function getDishesPage(
  actor: UserActor,
  query: DishesQuery,
  now = new Date(),
): Promise<DishesPage> {
  requireRead(actor);
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const sort = query.sort ?? defaultSort(query.tab);
  const q = query.q.trim();
  const searching = codePoints(q) >= 2;

  return runAs(actor, async (ctx) => {
    const dishes = await repo.findAllDishes(ctx);
    const facts = await rowFacts(ctx, viewer, dishes, dishes);
    const matches = searching
      ? new Map(
          (await repo.searchDishes(ctx, q, searchTerms(q))).map((row) => [row.id, row.old_slug]),
        )
      : null;

    const items = dishes.map((dish) => {
      const row = rowOf(dish, facts, viewer, clock, matches?.get(dish.id) ?? null);
      return { dish, row, photos: facts.photos.get(dish.id) ?? [] };
    });
    const filtered = items.filter(
      ({ row }) =>
        (matches === null || matches.has(row.id)) &&
        (query.cuisine === null || row.cuisine === query.cuisine) &&
        (!query.special || row.isSpecial) &&
        query.tags.every((tag) => row.tags.includes(tag)) &&
        matchesFix(row.flags, query.fix),
    );
    const countIn = (tab: DishTab) =>
      filtered.filter(({ dish, row }) =>
        inTab(tab, { state: row.state, isAvailable: dish.isAvailable }),
      ).length;
    const counts = {
      on: countIn('on'),
      soldOut: countIn('soldout'),
      hidden: countIn('hidden'),
      drafts: countIn('drafts'),
      all: filtered.length,
    };

    const inThisTab = filtered.filter(({ dish, row }) =>
      inTab(query.tab, { state: row.state, isAvailable: dish.isAvailable }),
    );
    const byId = new Map(inThisTab.map((item) => [item.dish.id, item.row]));
    const sorted = sortDishes(
      inThisTab.map(({ dish, row }) => sortFactsOf(dish, row)),
      sort,
      query.dir,
    );
    const pageSize = DISH_LIMITS.listPage;
    const total = sorted.length;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(query.page, pageCount);
    const rows = sorted
      .slice((page - 1) * pageSize, page * pageSize)
      .flatMap((sorting) => byId.get(sorting.id) ?? []);

    const onMenu = items.filter(({ row }) => row.state === 'on');
    const onMenuByCuisine = perCuisine(
      (cuisine) => onMenu.filter(({ row }) => row.cuisine === cuisine).length,
    );

    let didYouMean: string | null = null;
    if (matches !== null && matches.size === 0) {
      const title = await repo.similarTitle(ctx, q);
      didYouMean = title ? didYouMeanWords(title) : null;
    }
    let otherTabMatches: DishesPage['otherTabMatches'] = null;
    if (searching && total === 0) {
      const other = OTHER_TABS.filter((tab) => tab !== query.tab)
        .map((tab) => ({ tab, count: countIn(tab) }))
        .find((entry) => entry.count > 0);
      if (other && query.tab !== 'all') {
        otherTabMatches = { ...other, words: otherTabWords(query.tab, q, other) };
      }
    }

    return {
      serverNow: now.toISOString(),
      todayOpensAt: iso(clock.todayOpensAt),
      query: { ...query, sort },
      rows,
      total,
      page,
      pageCount,
      pageSize,
      counts,
      problems: problemsOf(onMenu.map(({ row, photos }) => ({ photos, soldOut: row.soldOut }))),
      didYouMean,
      otherTabMatches,
      onMenuByCuisine,
      readOnly: !viewer.canUpdate,
    };
  });
}

// ------------------------------------------------------------------ the form's context (§5.2)

export async function getDishFormContext(
  actor: UserActor,
  now = new Date(),
): Promise<DishFormContext> {
  requireRead(actor);
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const dishes = await runAs(actor, (ctx) => repo.findAllDishes(ctx));
  const specials = dishes.filter((dish) => dish.onMenu && dish.isSpecial);
  return {
    serverNow: now.toISOString(),
    todayOpensAt: iso(clock.todayOpensAt),
    limits: DISH_LIMITS,
    usualFlavors: USUAL_FLAVORS,
    flavorSources: dishes
      .filter((dish) => dish.flavors.length > 0)
      .toSorted(byTitle)
      .map((dish) => ({ id: dish.id, title: dish.title, flavors: dish.flavors })),
    specials: { count: specials.length, names: specials.toSorted(byTitle).map((d) => d.title) },
    onMenuCount: dishes.filter((dish) => dish.onMenu).length,
    dishCount: dishes.length,
    canSetPrice: viewer.canCreate,
    readOnly: !viewer.canUpdate,
  };
}

// ------------------------------------------------------------------ a dish (§5.3)

function photoViews(
  photos: readonly repo.PhotoRecord[],
  names: ReadonlyMap<string, string>,
  clock: MenuClock,
): PhotoView[] {
  return photos.map((photo) =>
    photoViewOf(
      photo,
      photo.addedById ? (names.get(photo.addedById) ?? null) : null,
      clock,
      (field) => logger.warn({ photoId: photo.id, field }, 'stored credit link failed its check'),
    ),
  );
}

export function contentViewOf(dish: repo.DishRecord, photos: PhotoView[]): DishContentView {
  return {
    title: dish.title,
    slug: dish.slug,
    description: dish.description,
    cuisine: dish.cuisine,
    priceCents: dish.priceCents,
    prepMinutes: dish.prepMinutes,
    flavors: dish.flavors,
    tags: dish.tags,
    isSpecial: dish.isSpecial,
    photos,
  };
}

const saveModesOf = (viewer: MenuViewer, state: DishState): SaveDishMode[] =>
  !viewer.canUpdate ? [] : state === 'draft' ? ['draft', 'put-on'] : ['save'];

/** The editor's view inside a transaction; null for a deleted or unknown dish. */
export async function editorIn(
  ctx: DbContext,
  viewer: MenuViewer,
  clock: MenuClock,
  dishId: string,
): Promise<DishEditorView | null> {
  const dish = await repo.findDish(ctx, dishId);
  if (!dish) return null;
  const photos = await repo.findLivePhotos(ctx, [dish.id]);
  const oldSlugs = await repo.findOldSlugs(ctx, [dish.id]);
  const counts = (await repo.dishCounts(ctx, [dish.id])).get(dish.id);
  const specials = (await repo.findAllDishes(ctx)).filter((d) => d.onMenu && d.isSpecial);
  const names = await repo.staffNames(ctx, [
    dish.soldOutById,
    dish.hiddenById,
    dish.updatedById,
    dish.createdById,
    ...photos.map((photo) => photo.addedById),
  ]);
  const roles = await repo.staffRoles(ctx, [dish.soldOutById]);
  const dbNow = await repo.dbNow(ctx);
  const events = viewer.isDemo ? [] : await repo.openUndos(ctx, viewer.userId, dbNow, [dish.id]);

  const state = stateOf(dish);
  const soldOut = soldOutViewOf(dish, names, roles, clock);
  const hidden = hiddenViewOf(dish, names, clock);
  const views = photoViews(photos, names, clock);
  const createdByName = dish.createdById ? (names.get(dish.createdById) ?? null) : null;
  const editedByName = editorName(dish.updatedById, names);
  const priceLocked = dish.publishedAt !== null;
  const actions = dishActions(viewer, { state, isAvailable: dish.isAvailable });
  const undo =
    events
      .filter((event) => event.kind !== 'moved')
      .map((event) => undoOf(event, { ...dish, state }, dbNow))
      .find((found) => found !== null) ?? null;

  return {
    ...contentViewOf(dish, views),
    serverNow: clock.now.toISOString(),
    todayOpensAt: iso(clock.todayOpensAt),
    id: dish.id,
    version: dish.version,
    state,
    oldSlugs: oldSlugs.map((old) => ({ slug: old.slug, until: old.replacedAt.toISOString() })),
    firstOnMenuAt: iso(dish.publishedAt),
    onMenuSince: iso(dish.onMenuSince),
    soldOut,
    hidden,
    priceLocked,
    priceLockedWords: priceLocked && !viewer.canPrice ? PRICE_LOCKED_WORDS : null,
    orderedCount: counts?.ordered ?? 0,
    favoritesCount: counts?.favorites ?? 0,
    specials: {
      count: specials.length,
      names: specials.map((d) => d.title).toSorted((a, b) => a.localeCompare(b, 'en')),
    },
    flags: flagsOf({ title: dish.title, state }, photos, soldOut, clock),
    headerLine: headerLine(
      {
        slug: dish.slug,
        onMenu: dish.onMenu,
        version: dish.version,
        createdBy: createdByName ?? 'the seed',
        editedBy: editedByName,
        editedAt: dish.editedAt,
      },
      clock.zone,
      clock.now,
    ),
    stateWords: STATE_WORDS[state],
    soldOutNote: soldOut && !viewer.isDemo && !viewer.canSwitch ? SOLD_OUT_NOTE : null,
    createdByName,
    editedByName,
    editedAt: dish.editedAt.toISOString(),
    saveModes: saveModesOf(viewer, state),
    actions,
    undo,
  };
}

export async function getDishEditor(
  actor: UserActor,
  dishId: string,
  now = new Date(),
): Promise<DishEditorView> {
  requireRead(actor);
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const view = await runAs(actor, (ctx) => editorIn(ctx, viewer, clock, dishId));
  if (!view) throw notFound('That dish');
  return view;
}

// ------------------------------------------------------------------ history (§5.4)

const encodeCursor = (event: { at: Date; seq: bigint }) =>
  Buffer.from(`${event.at.toISOString()}|${event.seq}`).toString('base64url');

function decodeCursor(cursor: string | undefined): { at: Date; seq: bigint } | null {
  if (!cursor) return null;
  const [at, seq] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime()) || !seq || !/^[0-9]{1,18}$/.test(seq)) return null;
  return { at: when, seq: BigInt(seq) };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const recordOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

const ACTOR_KINDS: readonly ActorKind[] = ['staff', 'system', 'seed'];
const actorKindOf = (kind: string): ActorKind =>
  ACTOR_KINDS.find((known) => known === kind) ?? 'system';

const COMPARED = ['title', 'description'] as const;

/** The orders a hide names: the ones waiting for payment and the ones it cancelled. */
const HIDE_ORDER_LISTS = ['unpaidOrders', 'cancelledOrders'] as const;

function hideOrderIds(event: repo.EventRecord): string[] {
  if (event.kind !== 'hidden') return [];
  const changes = recordOf(event.changes);
  return HIDE_ORDER_LISTS.flatMap((field) => {
    const orders = changes[field];
    return Array.isArray(orders)
      ? orders.flatMap((order) =>
          isRecord(order) && typeof order.id === 'string' ? [order.id] : [],
        )
      : [];
  });
}

/** A hide's order lists cut to `shown`; every list stays when `shown` is null. */
function shownOrdersOf(changes: Record<string, unknown>, shown: ReadonlySet<string> | null) {
  if (!shown) return changes;
  const keep = (orders: unknown) =>
    Array.isArray(orders)
      ? orders.filter(
          (order) => isRecord(order) && typeof order.id === 'string' && shown.has(order.id),
        )
      : [];
  return Object.fromEntries(
    Object.entries(changes).map(([field, value]) => [
      field,
      (HIDE_ORDER_LISTS as readonly string[]).includes(field) ? keep(value) : value,
    ]),
  );
}

function historyEntryOf(
  event: repo.EventRecord,
  of: repo.EventRecord | null,
  photo: repo.PhotoRecord | null,
  viewer: MenuViewer,
  clock: MenuClock,
  shownOrders: ReadonlySet<string> | null,
): DishHistoryEntry {
  const kind = oneOf(DISH_HISTORY_KINDS, event.kind) ?? 'saved';
  const changes =
    kind === 'hidden'
      ? shownOrdersOf(recordOf(event.changes), shownOrders)
      : recordOf(event.changes);
  const actorKind = actorKindOf(event.actorKind);
  const name = actorKind === 'staff' ? nameFor(viewer, event.actorId, event.actorName) : null;
  const by = actorWords({ kind: actorKind, name, role: event.actorRole });
  const { words, details } = historyWords({
    kind,
    changes,
    by,
    source: event.source,
    of: of
      ? { kind: oneOf(DISH_HISTORY_KINDS, of.kind) ?? 'saved', changes: recordOf(of.changes) }
      : null,
  });
  const compare =
    kind === 'saved'
      ? COMPARED.flatMap((field) => {
          const pair = changes[field];
          return Array.isArray(pair) && pair.length === 2
            ? [{ field, old: String(pair[0]), new: String(pair[1]) }]
            : [];
        })
      : [];
  const canRestore = photo ? restorable(photo, clock.now) : false;
  return {
    id: event.id,
    kind,
    words,
    details,
    at: event.at.toISOString(),
    dayWords: dayWords(event.at, clock.zone, clock.now),
    timeWords: clockZoneWords(event.at, clock.zone),
    byName: name ?? by,
    byRole: actorKind === 'staff' ? event.actorRole : null,
    fields: kind === 'saved' ? Object.keys(changes) : [],
    compare,
    stepUpPassed: event.stepUp !== null,
    undo: kind === 'undone',
    version: event.version,
    photo: photo
      ? {
          photoId: photo.id,
          url: photo.url,
          restorable: kind === 'photo-removed' && canRestore,
          words:
            kind === 'photo-removed' && photo.removedAt && !canRestore
              ? PHOTO_FILE_GONE_WORDS
              : null,
        }
      : null,
  };
}

export async function getDishHistory(
  actor: UserActor,
  input: { dishId: string; cursor?: string | undefined },
  now = new Date(),
): Promise<DishHistoryPage> {
  requireRead(actor);
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const take = DISH_LIMITS.historyPage;
  return runAs(actor, async (ctx) => {
    const dish = await repo.findDish(ctx, input.dishId);
    if (!dish) throw notFound('That dish');
    const events = await repo.findHistory(ctx, dish.id, decodeCursor(input.cursor), take + 1);
    const page = events.slice(0, take);
    const ofIds = page.flatMap((event) => (event.undoOf ? [event.undoOf] : []));
    const reversed = new Map((await repo.findEventsByIds(ctx, ofIds)).map((e) => [e.id, e]));
    const photoIds = page.flatMap((event) => {
      const id = recordOf(event.changes).photoId;
      return event.kind.startsWith('photo-') && typeof id === 'string' ? [id] : [];
    });
    const photos = new Map((await repo.findPhotosByIds(ctx, photoIds)).map((p) => [p.id, p]));
    // The demo admin reads only the orders row-level security shows it: demo and sample
    // customers' (security S1). Everyone else who reads the history reads every order.
    const shownOrders = viewer.isDemo
      ? await repo.readableOrderIds(ctx, page.flatMap(hideOrderIds))
      : null;
    const last = page.at(-1);
    return {
      dishId: dish.id,
      entries: page.map((event) => {
        const photoId = recordOf(event.changes).photoId;
        const photo = typeof photoId === 'string' ? (photos.get(photoId) ?? null) : null;
        return historyEntryOf(
          event,
          event.undoOf ? (reversed.get(event.undoOf) ?? null) : null,
          event.kind.startsWith('photo-') ? photo : null,
          viewer,
          clock,
          shownOrders,
        );
      }),
      nextCursor: events.length > take && last ? encodeCursor(last) : null,
    };
  });
}

// ------------------------------------------------------------------ put a photo back (§5.5)

export async function getPhotoRestore(
  actor: UserActor,
  input: { dishId: string; photoId: string },
  now = new Date(),
): Promise<PhotoRestoreView> {
  requireRead(actor);
  const clock = await menuClock(now);
  return runAs(actor, async (ctx) => {
    const photo = await repo.findPhoto(ctx, input.dishId, input.photoId);
    if (!photo?.removedAt || !restorable(photo, now)) throw notFound('That photo');
    const names = await repo.staffNames(ctx, [photo.addedById]);
    const [view] = photoViews([photo], names, clock);
    if (!view) throw notFound('That photo');
    return {
      kind: 'restore',
      photo: view,
      note: photoRestoreNote(photo.removedAt, clock.zone, clock.now),
    };
  });
}

// ------------------------------------------------------------------ the menu order (§5.6)

export async function menuOrderIn(
  ctx: DbContext,
  viewer: MenuViewer,
  clock: MenuClock,
  cuisine: Cuisine,
): Promise<MenuOrderView> {
  const dishes = (await repo.findAllDishes(ctx)).filter((dish) => dish.onMenu);
  const tab = dishes.filter((dish) => dish.cuisine === cuisine).toSorted(byTabOrder);
  const photos = groupPhotos(
    await repo.findLivePhotos(
      ctx,
      tab.map((dish) => dish.id),
    ),
  );
  const orders = await repo.findMenuOrders(ctx);
  const orderVersion = orders.find((order) => order.cuisine === cuisine)?.version ?? 1;
  const last = await repo.lastOrderSave(ctx, cuisine);
  const dbNow = await repo.dbNow(ctx);
  const events = viewer.isDemo ? [] : await repo.openUndos(ctx, viewer.userId, dbNow);
  // A save writes one row per dish it moved; its Undo is the row of the first place it changed,
  // the same one the save answered with.
  const moved = events
    .filter((event) => {
      const changes = recordOf(event.changes);
      return (
        event.kind === 'moved' &&
        changes.cuisine === cuisine &&
        Number(changes.orderVersion) === orderVersion
      );
    })
    .toSorted(
      (a, b) => Number(recordOf(a.changes).position) - Number(recordOf(b.changes).position),
    )[0];
  const byName = last ? nameFor(viewer, last.actorId, last.actorName) : null;
  const undo = moved
    ? undoOf(moved, { title: '', priceCents: 0, version: 0, isAvailable: true, state: 'on' }, dbNow)
    : null;
  return {
    serverNow: clock.now.toISOString(),
    cuisine,
    orderVersion,
    rows: tab.map((dish) => {
      const soldOut = soldOutViewOf(dish, new Map(), new Map(), clock);
      return {
        id: dish.id,
        title: dish.title,
        coverUrl: photos.get(dish.id)?.[0]?.url ?? null,
        soldOutWords: soldOut
          ? orderSoldOutWords(dish.soldOutAt, soldOut.beforeToday, clock.zone, clock.now)
          : null,
      };
    }),
    counts: perCuisine((c) => dishes.filter((dish) => dish.cuisine === c).length),
    lastSaved:
      last && byName
        ? {
            byName,
            at: last.at.toISOString(),
            words: lastOrderSaveWords(byName, cuisine, last.at, clock.zone, clock.now),
          }
        : null,
    readOnly: !viewer.canUpdate,
    undo,
  };
}

export async function getMenuOrder(
  actor: UserActor,
  cuisine: Cuisine,
  now = new Date(),
): Promise<MenuOrderView> {
  requireRead(actor);
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  return runAs(actor, (ctx) => menuOrderIn(ctx, viewer, clock, cuisine));
}

// ------------------------------------------------------------------ names and addresses (§2.2, §5.8)

async function holderOf(ctx: DbContext, id: string) {
  const dish = await repo.findDish(ctx, id);
  return dish
    ? { dish, holder: { title: dish.title, state: stateOf(dish), cuisine: dish.cuisine } }
    : null;
}

export function problemOf(facts: ProblemFacts, holderId: string | null = null): DishProblem {
  return {
    field: facts.field,
    code: facts.code,
    words: problemWords(facts),
    ...(holderId && facts.holder ? { link: { dishId: holderId, title: facts.holder.title } } : {}),
    ...(facts.suggestion ? { suggestion: facts.suggestion } : {}),
  };
}

/** NAME_TAKEN for a name another dish has, without case or accents (H2.3). */
export async function nameProblem(
  ctx: DbContext,
  title: string,
  exceptId: string | null,
): Promise<DishProblem | null> {
  const holderId = await repo.findTitleHolder(ctx, title, exceptId);
  if (!holderId) return null;
  const found = await holderOf(ctx, holderId);
  return problemOf({ field: 'title', code: 'NAME_TAKEN', holder: found?.holder ?? null }, holderId);
}

/** SLUG_INVALID, SLUG_TAKEN with a free suggestion, or SLUG_WAS_USED (§2.1–§2.2). */
export async function addressProblemIn(
  ctx: DbContext,
  slug: string,
  exceptId: string | null,
): Promise<DishProblem | null> {
  const why = addressProblem(slug);
  if (why) return problemOf({ field: 'slug', code: 'SLUG_INVALID', why });
  const { currentId, oldOfId } = await repo.findAddressHolders(ctx, slug);
  if (currentId && currentId !== exceptId) {
    const found = await holderOf(ctx, currentId);
    const taken = await repo.takenAddresses(ctx);
    const suggestion = freeAddressSuggestion(slug, (candidate) => taken.has(candidate));
    return problemOf(
      { field: 'slug', code: 'SLUG_TAKEN', slug, holder: found?.holder ?? null, suggestion },
      currentId,
    );
  }
  if (oldOfId && oldOfId !== exceptId) {
    const found = await holderOf(ctx, oldOfId);
    return problemOf(
      { field: 'slug', code: 'SLUG_WAS_USED', slug, holder: found?.holder ?? null },
      oldOfId,
    );
  }
  return null;
}

export async function checkDishName(
  actor: UserActor,
  input: { name: string; dishId?: string | undefined },
): Promise<FieldCheck> {
  requireRead(actor);
  const title = cleanText(input.name);
  if (codePoints(title) < DISH_LIMITS.nameMin) return { ok: true, words: null };
  const problem = await runAs(actor, (ctx) => nameProblem(ctx, title, input.dishId ?? null));
  return problem ? { ok: false, problem } : { ok: true, words: null };
}

export async function checkDishAddress(
  actor: UserActor,
  input: { slug: string; dishId?: string | undefined },
): Promise<FieldCheck> {
  requireRead(actor);
  const slug = input.slug.trim().toLowerCase();
  return runAs(actor, async (ctx) => {
    const problem = await addressProblemIn(ctx, slug, input.dishId ?? null);
    if (problem) return { ok: false, problem };
    const own = input.dishId ? await repo.findDish(ctx, input.dishId) : null;
    return { ok: true, words: own?.slug === slug ? null : addressFreeWords(slug) };
  });
}
