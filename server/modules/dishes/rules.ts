import { parseCreditLink } from '@/lib/photo-credit';
import {
  DISH_LIMITS,
  type DishProblemCode,
  type DishState,
  type DishTag,
  type PhotoCreditInput,
  type PhotoInput,
  REFUSED_LICENSES,
} from './schema';

/*
 * The menu admin's rules with no I/O (F12.5 §1–§2, §4). The definer functions repeat the ones
 * that guard writes; these give the screens their answers before anything is sent.
 */

const DAY_MS = 86_400_000;

/** `value` when it is one of `values`, else null: for reading a definer function's jsonb. */
export function oneOf<T extends string>(values: readonly T[], value: unknown): T | null {
  return values.find((known) => known === value) ?? null;
}

/** §1.2: a dish is a draft until it is first put on the menu, then on it or hidden. */
export function stateOf(row: { publishedAt: Date | null; hiddenAt: Date | null }): DishState {
  if (row.publishedAt === null) return 'draft';
  return row.hiddenAt === null ? 'on' : 'hidden';
}

/** "Has been on the menu": the price lock (U2), old addresses (A124.4), credits (A131.4). */
export const hasBeenOnMenu = (row: { publishedAt: Date | null }) => row.publishedAt !== null;

/** Whole calendar days between two instants in the store's zone, 0 on the same day. */
export function storeDaysBetween(from: Date, to: Date, zone: string): number {
  const dayOf = (at: Date) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
    return Date.parse(`${parts}T00:00:00Z`);
  };
  return Math.max(0, Math.round((dayOf(to) - dayOf(from)) / DAY_MS));
}

/**
 * §1.2: sold out is the kitchen's switch, not a state. `beforeToday` is a mark from before
 * today's opening (U11, U18); a mark with no time, or no opening to compare with, counts as old.
 */
export function soldOutOf(
  row: { isAvailable: boolean; soldOutAt: Date | null },
  todayOpensAt: Date | null,
  now: Date,
  zone: string,
): { since: Date | null; beforeToday: boolean; days: number } | null {
  if (row.isAvailable) return null;
  const since = row.soldOutAt;
  const beforeToday = since === null || todayOpensAt === null || since < todayOpensAt;
  return { since, beforeToday, days: since ? storeDaysBetween(since, now, zone) : 0 };
}

/** §4.4: a price change's facts. `percent` is rounded to whole percent, toward zero. */
export function priceChangeFacts(fromCents: number, toCents: number) {
  const ratio = fromCents > 0 ? (toCents - fromCents) / fromCents : 0;
  const percent = Math.trunc(Math.round(ratio * 1000) / 10);
  return {
    percent,
    cut: toCents < fromCents,
    /** More than 50% either way asks "Is $2.19 right?" (A126.4). */
    large: Math.abs(ratio) > 0.5,
  };
}

/** Vegan ticks Vegetarian (A129.1); tags come back in their enum order, each once. */
export function normalizeTags(tags: readonly DishTag[]): DishTag[] {
  const set = new Set(tags);
  if (set.has('VEGAN')) set.add('VEGETARIAN');
  return (['VEGETARIAN', 'VEGAN', 'SPICY'] as const).filter((tag) => set.has(tag));
}

const fold = (value: string) =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();

/** Names and flavors compare without case or accents (H2.3: "Pho Bo" is "Phở Bò"). */
export const sameName = (a: string, b: string) => fold(a) === fold(b);

/** The indexes of flavors already on the list earlier, ignoring case and accents (A127.1). */
export function duplicateFlavors(flavors: readonly string[]): number[] {
  const seen = new Set<string>();
  const repeats: number[] = [];
  flavors.forEach((flavor, index) => {
    const key = fold(flavor);
    if (seen.has(key)) repeats.push(index);
    seen.add(key);
  });
  return repeats;
}

export interface RuleProblem {
  field: string;
  code: DishProblemCode;
  why?: string;
}

/** §2.3: a credit's problems, `at` naming its field ("photos.1.credit"). */
export function creditProblems(credit: PhotoCreditInput, at: string): RuleProblem[] {
  if (credit.source === 'OWN') return [];
  const problems: RuleProblem[] = [];
  if (!credit.author) {
    problems.push({ field: `${at}.author`, code: 'PHOTO_CREDIT_REQUIRED', why: 'author' });
  }
  if (credit.authorUrl !== null && parseCreditLink(credit.authorUrl) === null) {
    problems.push({ field: `${at}.authorUrl`, code: 'CREDIT_LINK_INVALID' });
  }
  if (credit.originalUrl === null) {
    problems.push({ field: `${at}.originalUrl`, code: 'PHOTO_CREDIT_REQUIRED', why: 'original' });
  } else if (parseCreditLink(credit.originalUrl) === null) {
    problems.push({ field: `${at}.originalUrl`, code: 'CREDIT_LINK_INVALID' });
  }
  if (credit.source === 'UNSPLASH' || credit.source === 'PEXELS') return problems;
  const license = credit.license;
  if (license === null) {
    problems.push({ field: `${at}.license`, code: 'LICENSE_NOT_ALLOWED', why: 'missing' });
  } else if ((REFUSED_LICENSES as readonly string[]).includes(license)) {
    problems.push({ field: `${at}.license`, code: 'LICENSE_NOT_ALLOWED', why: license });
  } else if ((license === 'CC_BY_2_0' || license === 'CC_BY_4_0') && !credit.title) {
    problems.push({ field: `${at}.title`, code: 'PHOTO_CREDIT_REQUIRED', why: 'title' });
  }
  return problems;
}

/** §2.3: a non-seeded photo needs a credit once the dish is on the menu after the write. */
export const creditRequired = (madeAs: 'cutout' | 'circle' | 'seeded', onMenuAfter: boolean) =>
  madeAs !== 'seeded' && onMenuAfter;

/** §2.3: the cover is decorative or described; photos 2 to 6 are described, seeded ones excepted. */
export function needsDescription(
  index: number,
  photo: { alt: string | null; decorative: boolean; madeAs: 'cutout' | 'circle' | 'seeded' },
) {
  if (index === 0) return !photo.decorative && photo.alt === null;
  return photo.madeAs !== 'seeded' && photo.alt === null;
}

export interface PhotoDiff {
  kept: string[];
  added: string[];
  restored: string[];
  /** Live photos the save left out (A130.5). */
  removed: string[];
  /** The kept photos changed places among themselves. */
  reordered: boolean;
  /** The first photo is a different one than before. */
  coverChanged: boolean;
}

/**
 * §4.1: what a save does to the photos. `live` is the dish's live photos in their order; the
 * input lists the photos it keeps, in order, and any left out are removed.
 */
export function photoDiff(live: readonly string[], input: readonly PhotoInput[]): PhotoDiff {
  const kept: string[] = [];
  const added: string[] = [];
  const restored: string[] = [];
  for (const photo of input) {
    if (photo.kind === 'keep') kept.push(photo.photoId);
    else if (photo.kind === 'new') added.push(photo.uploadId);
    else restored.push(photo.photoId);
  }
  const keptSet = new Set(kept);
  const liveSet = new Set(live);
  const removed = live.filter((id) => !keptSet.has(id));
  const stillLive = live.filter((id) => keptSet.has(id));
  const keptInOrder = kept.filter((id) => liveSet.has(id));
  const reordered = stillLive.some((id, index) => keptInOrder[index] !== id);
  const first = input[0];
  const firstId =
    first === undefined ? null : first.kind === 'new' ? first.uploadId : first.photoId;
  return {
    kept,
    added,
    restored,
    removed,
    reordered,
    coverChanged: (live[0] ?? null) !== firstId,
  };
}

/** A saved tab order: 1024, 2048, … in the order given (§1.1). */
export const spacedPositions = (ids: readonly string[]) =>
  ids.map((id, index) => ({ id, position: (index + 1) * 1024 }));

/** The end of a tab (§1.1): after the last dish on the menu there. */
export const endOfTab = (positions: readonly number[]) =>
  (positions.length === 0 ? 0 : Math.max(...positions)) + 1024;

/** A tab's place for a dish on the menu, 1-based, in the storefront's order (A135.3). */
export function placeInTab(
  id: string,
  tab: readonly { id: string; position: number; title: string }[],
): number | null {
  const ordered = tab.toSorted(
    (a, b) =>
      a.position - b.position || a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id),
  );
  const index = ordered.findIndex((dish) => dish.id === id);
  return index === -1 ? null : index + 1;
}

/** An Undo still open, counted on the database's clock (F12 N14). */
export const undoOpen = (until: Date | null, dbNow: Date) => until !== null && dbNow <= until;

/** §2.5: is there room for one more? */
export const menuHasRoom = (onMenu: number) => onMenu < DISH_LIMITS.onMenuMax;
export const dishesHaveRoom = (dishes: number) => dishes < DISH_LIMITS.dishesMax;
export const specialsHaveRoom = (specialsOnMenu: number) =>
  specialsOnMenu < DISH_LIMITS.specialsMax;

/** The content fields a save changed, by name, for the audit and the notice. */
export function changedFields<T extends Record<string, unknown>>(before: T, after: T): (keyof T)[] {
  return (Object.keys(after) as (keyof T)[]).filter(
    (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  );
}

export interface MissingFact {
  field: string;
  why: 'title' | 'price' | 'description' | 'alt' | 'credit' | 'specials';
  position?: number;
}

/**
 * What put on and put back need (A132.1), as `app_dish_missing` checks it: a name, a price, a
 * description, each photo described (the cover may be decorative; seeded photos past it are let
 * through) and credited (seeded ones excepted), and room among the specials.
 */
export function missingOf(
  dish: { title: string; priceCents: number | null; description: string; isSpecial: boolean },
  photos: readonly {
    position: number;
    decorative: boolean;
    alt: string | null;
    madeAs: 'cutout' | 'circle' | 'seeded';
    credited: boolean;
  }[],
  otherSpecialsOnMenu: number,
): MissingFact[] {
  const missing: MissingFact[] = [];
  if (dish.title.trim().length < DISH_LIMITS.nameMin)
    missing.push({ field: 'title', why: 'title' });
  if (
    dish.priceCents === null ||
    dish.priceCents < DISH_LIMITS.priceMinCents ||
    dish.priceCents > DISH_LIMITS.priceMaxCents
  ) {
    missing.push({ field: 'priceCents', why: 'price' });
  }
  if (dish.description.trim().length < DISH_LIMITS.descriptionMin) {
    missing.push({ field: 'description', why: 'description' });
  }
  for (const photo of photos.toSorted((a, b) => a.position - b.position)) {
    const at = `photos.${photo.position - 1}`;
    const undescribed =
      photo.position === 1
        ? !photo.decorative && photo.alt === null
        : photo.madeAs !== 'seeded' && photo.alt === null;
    if (undescribed) missing.push({ field: `${at}.alt`, why: 'alt', position: photo.position });
    if (photo.madeAs !== 'seeded' && !photo.credited) {
      missing.push({ field: `${at}.credit`, why: 'credit', position: photo.position });
    }
  }
  if (dish.isSpecial && !specialsHaveRoom(otherSpecialsOnMenu)) {
    missing.push({ field: 'isSpecial', why: 'specials' });
  }
  return missing;
}
