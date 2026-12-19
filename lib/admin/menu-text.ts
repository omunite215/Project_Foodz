import type {
  CreditLicense,
  CreditSource,
  DishesPage,
  DishTab,
} from '@/server/modules/dishes/schema';
import type { ActionFailure } from '@/lib/action-result';
import { plural } from '@/lib/format';

/*
 * The menu admin's words worked out in the browser (F12.5 design 1.3, 1.10, 3.6 to 3.10, 4.9).
 * Everything about a dish's state (its chips' words, flags, sold-out lines, refusals) comes from
 * the server; these are the counts, the empty tabs, prices typed into a field and the credit
 * form's choices.
 */

/** "24 dishes" · "1 dish" · "No dishes" (A122.3: read once after a change). */
export const dishCountWords = (count: number) =>
  count === 0 ? 'No dishes' : count === 1 ? '1 dish' : `${count.toLocaleString('en-US')} dishes`;

// ------------------------------------------------------------------ the problems line (1.3)

export interface ProblemPart {
  fix: 'no-photo' | 'no-credit' | 'old-sold-out';
  words: string;
}

/** The problems line's parts, zero ones left out; empty when nothing needs fixing. */
export function problemParts(problems: NonNullable<DishesPage['problems']>): ProblemPart[] {
  const parts: ProblemPart[] = [];
  if (problems.noPhoto > 0) {
    parts.push({
      fix: 'no-photo',
      words:
        problems.noPhoto === 1 ? '1 dish has no photo' : `${problems.noPhoto} dishes have no photo`,
    });
  }
  if (problems.noCredit > 0) {
    parts.push({
      fix: 'no-credit',
      words:
        problems.noCredit === 1
          ? '1 photo has no credit'
          : `${problems.noCredit} photos have no credit`,
    });
  }
  if (problems.oldSoldOut > 0) {
    parts.push({
      fix: 'old-sold-out',
      words:
        problems.oldSoldOut === 1
          ? `1 dish has been sold out for ${soldOutAgeWords(problems.oldSoldOutDays)}`
          : `${problems.oldSoldOut} dishes have been sold out since before today`,
    });
  }
  return parts;
}

export const NOTHING_TO_FIX = 'Nothing to fix on the menu.';

/** "4 days" · "1 day" · "6 weeks" from 14 days (design 0.3). */
export function soldOutAgeWords(days: number): string {
  const whole = Math.max(1, Math.floor(days));
  if (whole >= 14) return plural(Math.floor(whole / 7), 'week');
  return plural(whole, 'day');
}

// ------------------------------------------------------------------ empty tabs (1.10)

export const EMPTY_TAB: Record<DishTab, { title: string; newDish: boolean }> = {
  on: { title: 'No dishes on the menu. Customers see an empty menu.', newDish: true },
  soldout: {
    title: 'Nothing is sold out. The kitchen marks dishes sold out on the order board.',
    newDish: false,
  },
  hidden: {
    title:
      'No hidden dishes. Hidden dishes keep their orders, ratings and address, ready to come back.',
    newDish: true,
  },
  drafts: {
    title: 'No drafts. New dishes wait here until you put them on the menu.',
    newDish: true,
  },
  all: { title: 'No dishes yet.', newDish: true },
};

export const noMatchWords = (q: string) =>
  q ? `No dish matches "${q}".` : 'No dishes match these filters.';

export const LIST_FAILED = "We couldn't load the menu. Try again.";
export const DISH_FAILED = "We couldn't load this dish. Try again.";

// ------------------------------------------------------------------ reads and refusals (4.9)

/** A failed read or write in words: the server's own sentence, or the wait for a limit. */
export function failureWords(failure: ActionFailure, fallback: string = LIST_FAILED): string {
  const words = failure.details?.words;
  if (typeof words === 'string' && words) return words;
  if (failure.code === 'RATE_LIMITED') {
    if (failure.message) return failure.message;
    const seconds = failure.retryAfterSeconds;
    return seconds ? `Too many requests. Try again in ${plural(seconds, 'second')}.` : fallback;
  }
  if (failure.code === 'INTERNAL') return fallback;
  return failure.message || fallback;
}

/** A refusal that only closes the dialog: the dish moved on, or the step can't apply. */
export const CLOSE_ONLY_CODES = new Set([
  'DISH_WAS_ORDERED',
  'DISH_IN_CAMPAIGN',
  'NOT_READY',
  'MENU_FULL',
  'INVALID_STATE',
  'FORBIDDEN',
  'NOT_FOUND',
  'DEMO_READ_ONLY',
  'PRICE_NOT_ALLOWED',
]);

// ------------------------------------------------------------------ price (3.6, 4.6)

/** "13.99", "$13.99", "13" and "13.9" as cents; anything else is null. */
export function parsePriceCents(raw: string): number | null {
  const text = raw.trim().replace(/^\$\s*/, '');
  if (!/^\d{1,4}(\.\d{0,2})?$/.test(text)) return null;
  const [whole = '0', fraction = ''] = text.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

/** Cents as the field shows them back: "13.00". */
export const priceFieldText = (cents: number) => (cents / 100).toFixed(2);

// ------------------------------------------------------------------ dietary tags (3.8)

const MEAT_WORDS = ['pork', 'beef', 'chicken', 'shrimp', 'fish sauce', 'anchovy'];
const ANIMAL_WORDS = ['egg', 'milk'];

/** The tag warning (A129.2): the first word that doesn't fit a ticked tag; never a refusal. */
export function tagWarning(
  description: string,
  tags: { vegetarian: boolean; vegan: boolean },
): string | null {
  const text = description.toLowerCase();
  const found = (words: readonly string[]) =>
    words.find((word) => new RegExp(`\\b${word}`, 'i').test(text)) ?? null;
  if (tags.vegetarian || tags.vegan) {
    const meat = found(MEAT_WORDS);
    if (meat) {
      return `The description mentions ${meat}. Check ${tags.vegan ? 'Vegan' : 'Vegetarian'} is right.`;
    }
  }
  if (tags.vegan) {
    const animal = found(ANIMAL_WORDS);
    if (animal) return `The description mentions ${animal}. Check Vegan is right.`;
  }
  return null;
}

// ------------------------------------------------------------------ credits (3.10)

export const SOURCE_LABELS: Record<CreditSource, string> = {
  OWN: 'Our own photo',
  UNSPLASH: 'Unsplash',
  PEXELS: 'Pexels',
  FLICKR: 'Flickr',
  WIKIMEDIA: 'Wikimedia Commons',
  OTHER: 'Another website',
};

export const USABLE_LICENSE_CHOICES: readonly { value: CreditLicense; label: string }[] = [
  { value: 'CC0_1_0', label: 'CC0 1.0 (public domain)' },
  { value: 'CC_BY_2_0', label: 'CC BY 2.0' },
  { value: 'CC_BY_4_0', label: 'CC BY 4.0' },
];

export const REFUSED_LICENSE_CHOICES: readonly { value: CreditLicense; label: string }[] = [
  { value: 'CC_BY_SA', label: 'CC BY-SA' },
  { value: 'CC_BY_NC', label: 'CC BY-NC' },
  { value: 'CC_BY_ND', label: 'CC BY-ND' },
  { value: 'ALL_RIGHTS_RESERVED', label: 'All rights reserved' },
  { value: 'UNKNOWN', label: "I don't know" },
];

/** The license a site's own photos carry, shown as text rather than a field. */
export const siteLicenseOf = (source: CreditSource): CreditLicense | null =>
  source === 'UNSPLASH' ? 'UNSPLASH' : source === 'PEXELS' ? 'PEXELS' : null;

/** Whether the source asks for a license choice (Flickr, Wikimedia Commons, another website). */
export const asksLicense = (source: CreditSource | '') =>
  source === 'FLICKR' || source === 'WIKIMEDIA' || source === 'OTHER';

// ------------------------------------------------------------------ photos (3.9)

export const photoAddLabel = (count: number, max: number) =>
  `Add photos, ${Math.min(count, max)} of ${max}`;

/** "You can add 2 more photos, so the first 2 were added." */
export const photosCutWords = (room: number) =>
  room === 1
    ? 'You can add 1 more photo, so the first 1 was added.'
    : `You can add ${room} more photos, so the first ${room} were added.`;
