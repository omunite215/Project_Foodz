import { type CreditLine, creditLineOf, type StoredCredit } from '@/lib/photo-credit';
import type { Cuisine } from '@/server/db/enums';
import { maskName } from '@/server/modules/promotions/words';
import type { DishRecord, EventRecord, PhotoRecord } from './repo';
import { hasBeenOnMenu, soldOutOf, stateOf, undoOpen } from './rules';
import {
  DISH_LIMITS,
  type DishActions,
  type DishFix,
  type DishFlag,
  type DishSort,
  type DishState,
  type DishTab,
  type DishUndo,
  type DishUndoStep,
  type HiddenView,
  type PhotoMadeAs,
  type PhotoView,
  type SoldOutView,
} from './schema';
import {
  hiddenWords,
  NO_PHOTO_FLAG,
  newCreditFlag,
  oldSoldOutFlag,
  photoMadeWords,
  SEEDED_CREDIT_FLAG,
  soldOutWords,
  undoLabel,
} from './text';

/*
 * The menu admin's views from records already read (F12.5 §5): no I/O, so the list, the editor
 * and the write answers build the same rows. Staff names come in already masked for the demo
 * admin (`app_staff_names`), except names kept as text in the history (`nameFor`).
 */

export interface MenuClock {
  zone: string;
  /** The store's latest opening at or before `now`; null when it has none. */
  todayOpensAt: Date | null;
  now: Date;
}

/** What the viewer may do, each already false for the demo admin. */
export interface MenuViewer {
  userId: string;
  isDemo: boolean;
  canCreate: boolean;
  canUpdate: boolean;
  canPrice: boolean;
  canDelete: boolean;
  /** Sold out and back on from here (`update-availability` with `read`). */
  canSwitch: boolean;
}

/** A staff name kept as text (the history), as this viewer may read it. */
export const nameFor = (
  viewer: Pick<MenuViewer, 'isDemo' | 'userId'>,
  actorId: string | null,
  name: string,
) => (viewer.isDemo && actorId !== viewer.userId ? maskName(name) : name);

/** §5's actions for one dish (A139.1: the demo admin can open and view, nothing else). */
export function dishActions(
  viewer: MenuViewer,
  dish: { state: DishState; isAvailable: boolean },
): DishActions {
  const on = dish.state === 'on';
  return {
    open: true,
    viewOnSite: on,
    duplicate: viewer.canCreate,
    changePrice: viewer.canPrice && dish.state !== 'draft',
    markSoldOut: viewer.canSwitch && on && dish.isAvailable,
    backOn: viewer.canSwitch && on && !dish.isAvailable,
    hide: viewer.canUpdate && on,
    putBack: viewer.canUpdate && dish.state === 'hidden',
    putOn: viewer.canUpdate && dish.state === 'draft',
    delete: viewer.canDelete,
    readOnly: viewer.isDemo,
  };
}

const STAFF_ROLES = ['kitchen', 'admin', 'support'] as const;
const staffRoleOf = (role: string | null | undefined) =>
  STAFF_ROLES.find((known) => known === role) ?? null;

export function soldOutViewOf(
  dish: Pick<DishRecord, 'isAvailable' | 'soldOutAt' | 'soldOutById'>,
  names: ReadonlyMap<string, string>,
  roles: ReadonlyMap<string, string>,
  clock: MenuClock,
): SoldOutView | null {
  const facts = soldOutOf(dish, clock.todayOpensAt, clock.now, clock.zone);
  if (!facts) return null;
  const id = dish.soldOutById;
  const byName = id ? (names.get(id) ?? null) : null;
  const byRole = id ? staffRoleOf(roles.get(id)) : null;
  const { words, spoken } = soldOutWords({ ...facts, byName, byRole }, clock.zone, clock.now);
  return {
    since: facts.since?.toISOString() ?? null,
    byName,
    byRole,
    beforeToday: facts.beforeToday,
    days: facts.days,
    words,
    spoken,
  };
}

export function hiddenViewOf(
  dish: Pick<DishRecord, 'hiddenAt' | 'hiddenById' | 'hiddenReason'>,
  names: ReadonlyMap<string, string>,
  clock: MenuClock,
): HiddenView | null {
  if (!dish.hiddenAt) return null;
  const byName = dish.hiddenById ? (names.get(dish.hiddenById) ?? null) : null;
  const facts = { since: dish.hiddenAt, byName, reason: dish.hiddenReason };
  return {
    since: dish.hiddenAt.toISOString(),
    byName,
    reason: dish.hiddenReason,
    words: hiddenWords(facts, clock.zone, clock.now),
  };
}

/** The facts `stateSpoken` and the flags read back from a view. */
export const soldOutFactsOf = (view: SoldOutView | null) =>
  view && {
    since: view.since ? new Date(view.since) : null,
    byName: view.byName,
    byRole: view.byRole,
    beforeToday: view.beforeToday,
    days: view.days,
  };

export const hiddenFactsOf = (view: HiddenView | null) =>
  view && { since: new Date(view.since), byName: view.byName, reason: view.reason };

// ------------------------------------------------------------------ photos

const MADE_AS: Record<PhotoRecord['madeAs'], PhotoMadeAs> = {
  CUTOUT: 'cutout',
  CIRCLE: 'circle',
  SEEDED: 'seeded',
};

export const madeAsOf = (photo: Pick<PhotoRecord, 'madeAs'>) => MADE_AS[photo.madeAs];

export function storedCreditOf(photo: PhotoRecord): StoredCredit | null {
  if (photo.creditSource === null) return null;
  return {
    source: photo.creditSource,
    author: photo.creditAuthor ?? '',
    authorUrl: photo.creditAuthorUrl,
    originalUrl: photo.creditOriginalUrl,
    title: photo.creditTitle,
    license: photo.creditLicense,
  };
}

export function photoViewOf(
  photo: PhotoRecord,
  addedByName: string | null,
  clock: MenuClock,
  onDropped?: (field: 'authorUrl' | 'originalUrl') => void,
): PhotoView {
  const madeAs = madeAsOf(photo);
  const credit = storedCreditOf(photo);
  const width = photo.upload?.width ?? null;
  const height = photo.upload?.height ?? null;
  const line: CreditLine | null = creditLineOf(credit, madeAs, onDropped);
  return {
    id: photo.id,
    url: photo.url,
    position: photo.position ?? 0,
    alt: photo.alt,
    decorative: photo.decorative,
    credit,
    madeAs,
    uploadId: photo.uploadId,
    width,
    height,
    soft:
      width !== null && height !== null && Math.min(width, height) < DISH_LIMITS.photoShortSideSoft,
    addedByName,
    addedAt: photo.addedAt.toISOString(),
    madeWords: photoMadeWords(madeAs, addedByName, photo.addedAt, clock.zone, clock.now, {
      credited: credit !== null,
    }),
    creditLine: line,
  };
}

/** A removed photo that can still come back: within 30 days and its file kept (A130.5). */
export function restorable(
  photo: Pick<PhotoRecord, 'removedAt' | 'fileDeletedAt'>,
  now: Date,
): boolean {
  if (!photo.removedAt || photo.fileDeletedAt) return false;
  return now.getTime() - photo.removedAt.getTime() < DISH_LIMITS.photoKeepDays * 86_400_000;
}

// ------------------------------------------------------------------ flags and problems

/** A121.3's flags, in the design's order. */
export function flagsOf(
  dish: Pick<DishRecord, 'title'> & { state: DishState },
  photos: readonly Pick<PhotoRecord, 'madeAs' | 'creditSource'>[],
  soldOut: SoldOutView | null,
  clock: MenuClock,
): DishFlag[] {
  const flags: DishFlag[] = [];
  if (photos.length === 0) flags.push(NO_PHOTO_FLAG);
  if (photos.some((photo) => photo.madeAs === 'SEEDED' && photo.creditSource === null)) {
    flags.push(SEEDED_CREDIT_FLAG);
  }
  const uncredited = photos.findIndex(
    (photo) => photo.madeAs !== 'SEEDED' && photo.creditSource === null,
  );
  if (uncredited >= 0) flags.push(newCreditFlag(uncredited + 1, dish.title));
  if (dish.state === 'on' && soldOut?.beforeToday) {
    const since = soldOut.since ? new Date(soldOut.since) : null;
    flags.push(oldSoldOutFlag(since, soldOut.days, clock.zone, clock.now));
  }
  return flags;
}

const FIX_FLAGS: Record<DishFix, readonly DishFlag['kind'][]> = {
  'no-photo': ['noPhoto'],
  'no-credit': ['creditMissing', 'creditMissingNew'],
  'old-sold-out': ['oldSoldOut'],
};

export const matchesFix = (flags: readonly DishFlag[], fix: DishFix | null) =>
  fix === null || flags.some((flag) => FIX_FLAGS[fix].includes(flag.kind));

/** The problems line (A121.3): dishes on the menu only. */
export function problemsOf(
  onMenu: readonly {
    photos: readonly Pick<PhotoRecord, 'creditSource'>[];
    soldOut: SoldOutView | null;
  }[],
) {
  let noPhoto = 0;
  let noCredit = 0;
  let oldSoldOut = 0;
  let oldSoldOutDays = 0;
  for (const dish of onMenu) {
    if (dish.photos.length === 0) noPhoto += 1;
    noCredit += dish.photos.filter((photo) => photo.creditSource === null).length;
    if (dish.soldOut?.beforeToday) {
      oldSoldOut += 1;
      oldSoldOutDays = Math.max(oldSoldOutDays, dish.soldOut.days);
    }
  }
  return { noPhoto, noCredit, oldSoldOut, oldSoldOutDays };
}

// ------------------------------------------------------------------ tabs and sorting

export function inTab(tab: DishTab, dish: { state: DishState; isAvailable: boolean }): boolean {
  switch (tab) {
    case 'on':
      return dish.state === 'on';
    case 'soldout':
      return dish.state === 'on' && !dish.isAvailable;
    case 'hidden':
      return dish.state === 'hidden';
    case 'drafts':
      return dish.state === 'draft';
    case 'all':
    default:
      return true;
  }
}

export const defaultSort = (tab: DishTab): DishSort =>
  tab === 'soldout' ? 'sold-out-longest' : 'menu';

const CUISINE_RANK: Record<Cuisine, number> = { KOREAN: 0, THAI: 1, VIETNAMESE: 2 };

export interface SortFacts {
  id: string;
  title: string;
  cuisine: Cuisine;
  position: number;
  priceCents: number;
  editedAt: Date;
  orderedCount: number;
  ratingAvg: number;
  ratingCount: number;
  isAvailable: boolean;
  soldOutAt: Date | null;
}

const byTitle = (a: SortFacts, b: SortFacts) =>
  a.title.localeCompare(b.title, 'en', { sensitivity: 'base' });

/** The first key of each sort; the title and the id break ties (§5.1). */
function primary(sort: DishSort, a: SortFacts, b: SortFacts): number {
  switch (sort) {
    case 'name':
      return byTitle(a, b);
    case 'price':
      return a.priceCents - b.priceCents;
    case 'edited':
      return a.editedAt.getTime() - b.editedAt.getTime();
    case 'orders':
      return a.orderedCount - b.orderedCount;
    case 'rating':
      return a.ratingAvg - b.ratingAvg || a.ratingCount - b.ratingCount;
    case 'sold-out-longest': {
      // Oldest mark first; a mark with no time is the oldest; available dishes last.
      const rank = (dish: SortFacts) =>
        dish.isAvailable ? Number.POSITIVE_INFINITY : (dish.soldOutAt?.getTime() ?? 0);
      const left = rank(a);
      const right = rank(b);
      return left === right ? 0 : left < right ? -1 : 1;
    }
    case 'menu':
    default:
      // As customers see it: by category, sold-out ones last, then the tab's order.
      return (
        CUISINE_RANK[a.cuisine] - CUISINE_RANK[b.cuisine] ||
        Number(!a.isAvailable) - Number(!b.isAvailable) ||
        a.position - b.position
      );
  }
}

export function sortDishes<T extends SortFacts>(
  dishes: readonly T[],
  sort: DishSort,
  dir: 'asc' | 'desc',
): T[] {
  const sign = dir === 'desc' ? -1 : 1;
  return dishes.toSorted(
    (a, b) => sign * primary(sort, a, b) || byTitle(a, b) || a.id.localeCompare(b.id),
  );
}

// ------------------------------------------------------------------ Undo

const UNDO_STEPS: Record<string, DishUndoStep> = {
  'put-on': 'put-on',
  hidden: 'hidden',
  'put-back': 'put-back',
  'price-changed': 'price',
  'photo-removed': 'photo-removed',
  moved: 'moved',
  'sold-out': 'sold-out',
  'back-on': 'back-on',
};

export const undoStepOf = (kind: string): DishUndoStep | null => UNDO_STEPS[kind] ?? null;

/**
 * The viewer's open Undo of `event`, or null once its window is over on the database's clock or
 * the dish has moved on so the Undo would only be refused (§4.9).
 */
export function undoOf(
  event: Pick<EventRecord, 'id' | 'kind' | 'version' | 'changes' | 'undoUntil'>,
  dish: Pick<DishRecord, 'title' | 'priceCents' | 'version' | 'isAvailable'> & {
    state: DishState;
  },
  dbNow: Date,
): DishUndo | null {
  const step = undoStepOf(event.kind);
  if (!step || !event.undoUntil || !undoOpen(event.undoUntil, dbNow)) return null;
  const changes =
    event.changes && typeof event.changes === 'object' && !Array.isArray(event.changes)
      ? event.changes
      : {};
  const current = {
    'put-on': dish.state === 'on',
    'put-back': dish.state === 'on',
    hidden: dish.state === 'hidden',
    price: dish.priceCents === Number(changes.to),
    'photo-removed': dish.version === event.version,
    moved: true,
    'sold-out': !dish.isAvailable,
    'back-on': dish.isAvailable,
  }[step];
  if (!current) return null;
  return {
    eventId: event.id,
    until: event.undoUntil.toISOString(),
    at: dbNow.toISOString(),
    step,
    label: undoLabel(step, dish.title),
  };
}

/** A record's state and whether it has been on the menu, in one place. */
export const stateFacts = (dish: Pick<DishRecord, 'publishedAt' | 'hiddenAt'>) => ({
  state: stateOf(dish),
  hasBeenOn: hasBeenOnMenu(dish),
});
