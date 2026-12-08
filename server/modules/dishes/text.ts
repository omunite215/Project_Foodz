import { CUISINE_LABELS, formatPrice, plural } from '@/lib/format';
import type { Cuisine } from '@/server/db/enums';
import {
  clockZoneWords,
  dayWords,
  listWhenWords,
  longDayWords,
  ordinal,
  sameStoreDay,
} from '@/server/modules/promotions/words';
import type {
  DishFlag,
  DishHistoryKind,
  DishProblemCode,
  DishState,
  DishTab,
  DishUndoStep,
  ImpactLine,
  ImpactLineKind,
} from './schema';
import { DISH_FIELD_ERRORS, DISH_LIMITS } from './schema';

/*
 * Every word the menu admin's screens take from the server (F12.5 design 1–5, contract §4–§5,
 * §16). Staff are named, never "he" or "she"; the kitchen reads "Alex Kim (Kitchen)", office
 * staff by name alone, the seed "the seed". Times are the store's. Names arrive already masked
 * for the demo admin.
 */

const andList = (items: readonly string[]) =>
  new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' }).format(items);

const possessive = (name: string) => (name.endsWith('s') ? `${name}'` : `${name}'s`);

const cuisineWords = (cuisine: Cuisine) => CUISINE_LABELS[cuisine];

/** A stored cuisine's label; history rows hold it as text. */
const storedCuisineWords = (value: unknown) =>
  Object.entries(CUISINE_LABELS).find(([cuisine]) => cuisine === value)?.[1] ?? String(value);

/** "The Korean order", or "The order" when the tab isn't known. */
const orderName = (cuisine: Cuisine | null) =>
  cuisine ? `The ${cuisineWords(cuisine)} order` : 'The order';

/** "6:10 pm" today, "Mon, Dec 7" another day. */
const sinceWords = (at: Date, zone: string, now: Date) =>
  sameStoreDay(at, now, zone) ? clockZoneWords(at, zone) : dayWords(at, zone, now);

/** "at 5:12 pm" today, "on Fri, Dec 4" another day. */
const atOrOnWords = (at: Date, zone: string, now: Date) =>
  sameStoreDay(at, now, zone) ? `at ${clockZoneWords(at, zone)}` : `on ${dayWords(at, zone, now)}`;

// ------------------------------------------------------------------ people

export type ActorKind = 'staff' | 'system' | 'seed';

/** "Alex Kim (Kitchen)" · "Taylor Brooks" · "the seed" · "Foodz (automatic)". */
export function actorWords(actor: {
  kind: ActorKind;
  name: string | null;
  role: string | null;
}): string {
  if (actor.kind === 'seed') return 'the seed';
  if (actor.kind === 'system') return 'Foodz (automatic)';
  const name = actor.name ?? 'A staff member';
  return actor.role === 'kitchen' ? `${name} (Kitchen)` : name;
}

/** The spoken form: "Alex Kim, Kitchen". */
const spokenActor = (name: string | null, role: string | null) =>
  name === null ? null : role === 'kitchen' ? `${name}, Kitchen` : name;

// ------------------------------------------------------------------ states (design 1.4)

export const STATE_WORDS: Record<DishState, string> = {
  on: 'On the menu',
  hidden: 'Hidden',
  draft: 'Draft · never on the menu',
};

export interface SoldOutFacts {
  since: Date | null;
  byName: string | null;
  byRole: string | null;
  beforeToday: boolean;
  days: number;
}

/**
 * "Sold out since 6:10 pm · Alex Kim (Kitchen)" today; "Sold out since Mon, Dec 7 (4 days) · …"
 * from before today's opening.
 */
export function soldOutWords(
  facts: SoldOutFacts,
  zone: string,
  now: Date,
): { words: string; spoken: string } {
  const by =
    facts.byName === null
      ? null
      : actorWords({ kind: 'staff', name: facts.byName, role: facts.byRole });
  const spokenBy = spokenActor(facts.byName, facts.byRole);
  if (facts.since === null) {
    return {
      words: by ? `Sold out · ${by}` : 'Sold out',
      spoken: spokenBy ? `Sold out, by ${spokenBy}.` : 'Sold out.',
    };
  }
  const when = sinceWords(facts.since, zone, now);
  const days = facts.beforeToday && facts.days > 0 ? ` (${plural(facts.days, 'day')})` : '';
  const spokenWhen = sameStoreDay(facts.since, now, zone)
    ? clockZoneWords(facts.since, zone)
    : longDayWords(facts.since, zone);
  return {
    words: `Sold out since ${when}${days}${by ? ` · ${by}` : ''}`,
    spoken: `Sold out since ${spokenWhen}${days}${spokenBy ? `, by ${spokenBy}` : ''}.`,
  };
}

export interface HiddenFacts {
  since: Date;
  byName: string | null;
  reason: string | null;
}

/** "Hidden since Sat, Oct 31 · Foodz Admin · Out of season" */
export function hiddenWords(facts: HiddenFacts, zone: string, now: Date): string {
  const parts = [`Hidden since ${sinceWords(facts.since, zone, now)}`];
  if (facts.byName) parts.push(facts.byName);
  if (facts.reason) parts.push(facts.reason);
  return parts.join(' · ');
}

/**
 * One phrase per row (design 1.4): "On the menu. Sold out since 6:10 pm, by Alex Kim, Kitchen." ·
 * "Hidden since Saturday, October 31, by Foodz Admin. Reason: Out of season." · "Draft, never on
 * the menu."
 */
export function stateSpoken(
  state: DishState,
  soldOut: SoldOutFacts | null,
  hidden: HiddenFacts | null,
  zone: string,
  now: Date,
): string {
  if (state === 'draft') return 'Draft, never on the menu.';
  const soldOutPart = soldOut ? ` ${soldOutWords(soldOut, zone, now).spoken}` : '';
  if (state === 'on' || hidden === null) return `On the menu.${soldOutPart}`;
  const when = sameStoreDay(hidden.since, now, zone)
    ? clockZoneWords(hidden.since, zone)
    : longDayWords(hidden.since, zone);
  const by = hidden.byName ? `, by ${hidden.byName}` : '';
  const reason = hidden.reason ? ` Reason: ${hidden.reason}.` : '';
  return `Hidden since ${when}${by}.${reason}${soldOutPart}`;
}

// ------------------------------------------------------------------ flags (A121.3, design 1.4)

export const NO_PHOTO_FLAG: DishFlag = {
  kind: 'noPhoto',
  short: 'No photo',
  words: 'No photo: customers see an empty plate.',
};

export const SEEDED_CREDIT_FLAG: DishFlag = {
  kind: 'creditMissing',
  short: 'Credit missing',
  words: 'Credit missing: this photo came from the original design file. Replace it before launch.',
};

export const newCreditFlag = (photo: number, title: string): DishFlag => ({
  kind: 'creditMissingNew',
  short: 'Credit missing',
  words: `Credit missing: photo ${photo} needs a credit before ${title} goes on the menu.`,
});

export function oldSoldOutFlag(
  since: Date | null,
  days: number,
  zone: string,
  now: Date,
): DishFlag {
  const short = days > 0 ? `Sold out ${plural(days, 'day')}` : 'Sold out since before today';
  if (since === null) return { kind: 'oldSoldOut', short, words: 'Sold out since before today' };
  const length = days > 0 ? ` (${plural(days, 'day')})` : '';
  return {
    kind: 'oldSoldOut',
    short,
    words: `Sold out since ${sinceWords(since, zone, now)}${length}`,
  };
}

// ------------------------------------------------------------------ the list and the editor

/** "3rd in Korean" */
export const positionWords = (place: number, cuisine: Cuisine) =>
  `${ordinal(place)} in ${cuisineWords(cuisine)}`;

/** "Korean · 12 on the menu" */
export const groupWords = (cuisine: Cuisine, onMenu: number) =>
  `${cuisineWords(cuisine)} · ${onMenu} on the menu`;

/** "Changed by Taylor Brooks just now" */
export const changedJustNowWords = (byName: string) => `Changed by ${byName} just now`;

/** "Ordered 1,284 times" · "Never ordered" */
export const orderedWords = (count: number) =>
  count === 0 ? 'Never ordered' : `Ordered ${plural(count, 'time')}`;

/** "Old address /menu/basil-pork-and-fried-eggs" */
export const oldAddressWords = (slug: string) => `Old address /menu/${slug}`;

/** "24 dishes" · "1 dish" · "No dishes" */
export const dishCountWords = (count: number) =>
  count === 0 ? 'No dishes' : plural(count, 'dish', 'dishes');

/** "3 photos" · "1 photo" */
export const photoCountWords = (count: number) => plural(count, 'photo');

/**
 * The editor's header: "/menu/japchae · v4 · edited by Taylor Brooks at 5:12 pm" · "v1 ·
 * created by the seed". The address shows once customers can open it.
 */
export function headerLine(
  facts: {
    slug: string;
    onMenu: boolean;
    version: number;
    createdBy: string;
    editedBy: string;
    editedAt: Date;
  },
  zone: string,
  now: Date,
): string {
  const parts: string[] = [];
  if (facts.onMenu) parts.push(`/menu/${facts.slug}`);
  parts.push(`v${facts.version}`);
  parts.push(
    facts.version === 1
      ? `created by ${facts.createdBy}`
      : `edited by ${facts.editedBy} ${atOrOnWords(facts.editedAt, zone, now)}`,
  );
  return parts.join(' · ');
}

/** "Edited by Taylor Brooks · Fri, 5:12 pm" */
export const editedWords = (byName: string, at: Date, zone: string, now: Date) =>
  `Edited by ${byName} · ${listWhenWords(at, zone, now)}`;

export const PRICE_LOCKED_WORDS = 'Ask an admin to change the price.';
export const SOLD_OUT_NOTE = 'The kitchen and admins change this on the order board.';

/** `No dish on the menu matches "mango". 1 hidden dish does.` */
const TAB_NOUNS: Record<DishTab, { none: string; one: string; many: string }> = {
  on: { none: 'No dish on the menu', one: 'dish on the menu', many: 'dishes on the menu' },
  soldout: { none: 'No sold-out dish', one: 'sold-out dish', many: 'sold-out dishes' },
  hidden: { none: 'No hidden dish', one: 'hidden dish', many: 'hidden dishes' },
  drafts: { none: 'No draft', one: 'draft', many: 'drafts' },
  all: { none: 'No dish', one: 'dish', many: 'dishes' },
};

export function otherTabWords(tab: DishTab, q: string, other: { tab: DishTab; count: number }) {
  const there = TAB_NOUNS[other.tab];
  const count = plural(other.count, there.one, there.many);
  return `${TAB_NOUNS[tab].none} matches "${q}". ${count} ${other.count === 1 ? 'does' : 'do'}.`;
}

/** "/menu/japchae is free." */
export const addressFreeWords = (slug: string) => `/menu/${slug} is free.`;

/** The menu order's line for a sold-out dish (design 2): it keeps its place, customers see it last. */
export function orderSoldOutWords(
  since: Date | null,
  beforeToday: boolean,
  zone: string,
  now: Date,
): string {
  const when = !beforeToday
    ? 'Sold out today'
    : since === null
      ? 'Sold out since before today'
      : `Sold out since ${dayWords(since, zone, now)}`;
  return `${when} · customers see it last`;
}

export const didYouMeanWords = (title: string) => `Did you mean ${title}?`;

// ------------------------------------------------------------------ photos

/**
 * "Cut-out · added by Taylor Brooks · 4:48 pm" · "From the original design file" · "Cut-out · added
 * by the seed" (a seeded photo with its credit: a cut-out of an openly licensed original).
 */
export function photoMadeWords(
  madeAs: 'cutout' | 'circle' | 'seeded',
  addedBy: string | null,
  addedAt: Date,
  zone: string,
  now: Date,
  options: { credited?: boolean } = {},
): string {
  if (madeAs === 'seeded') {
    return options.credited ? 'Cut-out · added by the seed' : 'From the original design file';
  }
  const made = madeAs === 'cutout' ? 'Cut-out' : 'Cropped to a circle';
  const parts = [made];
  if (addedBy) parts.push(`added by ${addedBy}`);
  parts.push(listWhenWords(addedAt, zone, now));
  return parts.join(' · ');
}

export const SEEDED_CREDIT_WORDS =
  'From the original design file. Its source is unknown, so replace it before launch.';
export const SEEDED_CREDITED_WORDS =
  "This photo came with its credit, so the credit can't be changed here.";
export const PHOTO_FILE_GONE_WORDS = 'Its file was deleted after 30 days.';

/** "Photo put back from Fri, 5:12 pm. Check its place, then save." */
export const photoRestoreNote = (removedAt: Date, zone: string, now: Date) =>
  `Photo put back from ${listWhenWords(removedAt, zone, now)}. Check its place, then save.`;

// ------------------------------------------------------------------ problems (§2)

export interface ProblemFacts {
  field: string;
  code: DishProblemCode;
  why?: string;
  /** The dish being saved ("Japchae from above…" examples, "before Japchae goes on…"). */
  title?: string;
  /** NAME_TAKEN, SLUG_TAKEN, SLUG_WAS_USED: the dish that holds it. */
  holder?: { title: string; state: DishState; cuisine: Cuisine } | null;
  /** NAME_TAKEN in a race: who created it a moment ago. */
  justCreatedBy?: string | null;
  slug?: string;
  suggestion?: string | null;
  flavor?: string;
}

/** The photo a field names, 1-based: "photos.1.credit.license" is photo 2. */
export function photoNumberOf(field: string): number | null {
  const match = /^photos\.(\d+)(\.|$)/.exec(field);
  return match ? Number(match[1]) + 1 : null;
}

const LICENSE_REFUSED_WORDS =
  'We can only use photos we own or whose license allows this. Find another photo.';

const LICENSE_WORDS: Record<string, string> = {
  CC_BY_NC:
    "CC BY-NC and CC BY-ND photos can't be used: Foodz is a business, and a cut-out changes the photo.",
  CC_BY_ND:
    "CC BY-NC and CC BY-ND photos can't be used: Foodz is a business, and a cut-out changes the photo.",
  CC_BY_SA:
    "CC BY-SA photos can't be used here: we'd have to share our cut-out under the same license.",
  ALL_RIGHTS_RESERVED:
    'We can only use photos we own or whose license allows this. Find another photo.',
  UNKNOWN: 'We can only use photos we own or whose license allows this. Find another photo.',
  missing: 'Choose the license.',
};

const ADDRESS_WORDS = {
  missing: DISH_FIELD_ERRORS.slugMissing,
  length: DISH_FIELD_ERRORS.slugLength,
  pattern: DISH_FIELD_ERRORS.slugPattern,
} as const;

function nameTakenWords(facts: ProblemFacts): string {
  if (facts.justCreatedBy) {
    return `${facts.holder?.title ?? facts.title ?? 'This dish'} was just created by ${facts.justCreatedBy}.`;
  }
  const holder = facts.holder;
  if (!holder) return 'Another dish has this name.';
  if (holder.state === 'on') {
    return `${holder.title} is already on the menu (${cuisineWords(holder.cuisine)}).`;
  }
  if (holder.state === 'hidden') {
    return `${holder.title} is already a dish (hidden). Put it back instead?`;
  }
  return `${holder.title} is already a draft. Open it instead?`;
}

function slugTakenWords(facts: ProblemFacts): string {
  const address = `/menu/${facts.slug ?? ''}`;
  const holder = facts.holder;
  if (!holder) return `${address} is taken. Choose another.`;
  if (holder.state !== 'on') {
    return `${address} belongs to ${holder.title} (${holder.state === 'hidden' ? 'hidden' : 'draft'}).`;
  }
  return facts.suggestion
    ? `${address} is ${possessive(holder.title)} address. Try ${facts.suggestion}, or change the name.`
    : `${address} is ${possessive(holder.title)} address. Change the name or the address.`;
}

/** The words of one save problem (§2.1–§2.5). */
export function problemWords(facts: ProblemFacts): string {
  const photo = photoNumberOf(facts.field);
  switch (facts.code) {
    case 'NAME_TAKEN':
      return nameTakenWords(facts);
    case 'SLUG_INVALID':
      return facts.why === 'missing' || facts.why === 'length'
        ? ADDRESS_WORDS[facts.why]
        : ADDRESS_WORDS.pattern;
    case 'SLUG_TAKEN':
      return slugTakenWords(facts);
    case 'SLUG_WAS_USED':
      return facts.holder
        ? `/menu/${facts.slug ?? ''} used to be ${possessive(facts.holder.title)} address and still leads there. Choose another.`
        : `/menu/${facts.slug ?? ''} used to be another dish's address and still leads there. Choose another.`;
    case 'PRICE_OUT_OF_RANGE':
      return DISH_FIELD_ERRORS.price;
    case 'TOO_MANY_FLAVORS':
      return DISH_FIELD_ERRORS.flavorsMax;
    case 'FLAVOR_DUPLICATE':
      return facts.flavor
        ? `${facts.flavor} is already on the list.`
        : 'That flavor is already on the list.';
    case 'TOO_MANY_PHOTOS':
      return DISH_FIELD_ERRORS.photosMax;
    case 'PHOTO_NOT_READY':
      return `Photo ${photo ?? 1} is still being checked.`;
    case 'PHOTO_NOT_USABLE':
      return "That photo can't be used here. Upload it again.";
    case 'PHOTO_DESCRIPTION_REQUIRED':
      return `Describe photo ${photo ?? 1} for people who can't see it, for example 'Japchae from above, with sesame and spring onion'.`;
    case 'PHOTO_CREDIT_REQUIRED':
      switch (facts.why) {
        case 'author':
          return DISH_FIELD_ERRORS.authorMissing;
        case 'original':
          return 'Add the link to the original photo.';
        case 'title':
          return 'Add the title of the original: CC BY photos credit it.';
        case 'source':
          return "Choose where it's from.";
        default:
          return `Photo ${photo ?? 1} needs a credit.`;
      }
    case 'LICENSE_NOT_ALLOWED':
      return LICENSE_WORDS[facts.why ?? 'missing'] ?? LICENSE_REFUSED_WORDS;
    case 'CREDIT_LINK_INVALID':
      return DISH_FIELD_ERRORS.link;
    case 'TOO_MANY_SPECIALS':
      return SPECIALS_FULL_WORDS;
    case 'FIELD_NOT_ALLOWED':
    default:
      if (facts.why === 'characters') return DISH_FIELD_ERRORS.characters;
      if (facts.why === 'length') return lengthWords(facts.field);
      if (facts.why === 'price') return 'Change the price with Change price.';
      if (facts.why === 'seeded') return SEEDED_CREDIT_WORDS;
      if (facts.why === 'seeded-credited') return SEEDED_CREDITED_WORDS;
      return DISH_FIELD_ERRORS.notHere;
  }
}

function lengthWords(field: string): string {
  if (field === 'title') return DISH_FIELD_ERRORS.titleLength;
  if (field === 'description') return DISH_FIELD_ERRORS.descriptionLength;
  if (field.startsWith('flavors.')) return DISH_FIELD_ERRORS.flavor;
  return DISH_FIELD_ERRORS.notHere;
}

/** "Fix 3 things to save" · "Fix 2 things to put Japchae on the menu" */
export const fixWords = (count: number, putOn: string | null) =>
  putOn
    ? `Fix ${plural(count, 'thing')} to put ${putOn} on the menu`
    : `Fix ${plural(count, 'thing')} to save`;

// ------------------------------------------------------------------ what put on needs (A132.1)

export interface MissingFacts {
  field: string;
  why: string;
  position?: number;
}

/** "Add a description." · "Photo 2 needs a credit." */
export function missingWords(missing: MissingFacts): string {
  const photo = missing.position ?? photoNumberOf(missing.field) ?? 1;
  switch (missing.why) {
    case 'title':
      return 'Add a name.';
    case 'price':
      return 'Add a price.';
    case 'description':
      return 'Add a description.';
    case 'alt':
      return photo === 1
        ? 'Describe the cover, or mark it decorative.'
        : `Describe photo ${photo}.`;
    case 'credit':
      return `Photo ${photo} needs a credit.`;
    case 'specials':
      return SPECIALS_FULL_WORDS;
    default:
      return 'Something is missing.';
  }
}

// ------------------------------------------------------------------ limits (§2.5)

export const SPECIALS_FULL_WORDS = `${DISH_LIMITS.specialsMax} dishes are already specials. Take one off first.`;
export const MENU_FULL_WORDS = {
  menu: `The menu holds up to ${DISH_LIMITS.onMenuMax} dishes. Hide one first.`,
  all: `Foodz keeps up to ${DISH_LIMITS.dishesMax} dishes. Delete a draft you don't need first.`,
} as const;

// ------------------------------------------------------------------ refusals (§16)

export const REFUSALS = {
  priceNotAllowed: PRICE_LOCKED_WORDS,
  priceInForm: 'Change the price with Change price.',
  samePrice: "That's the price now. Enter a different one.",
  draftPrice: "Set a draft's price in the form.",
  kitchenAnswer: 'Choose whether the kitchen can still make these orders.',
  undoOver: 'The time to undo is over.',
  undoNotYours: 'Only the person who made this change can undo it.',
  keyUsed: 'That request was already used for another change. Reload the page and try again.',
  stepUpHint: 'We ask for a code before price cuts, at most every 10 minutes.',
  readOnly: 'Read-only in the demo',
  notFound: 'That dish no longer exists.',
  noChanges: 'No changes to save.',
} as const;

/** "Japchae isn't ready for the menu." */
export const notReadyWords = (title: string) => `${title} isn't ready for the menu.`;

/** "That's 90% less than $21.99. Is $2.19 right?" */
export function priceCheckWords(fromCents: number, toCents: number, percent: number): string {
  const amount = `${Math.abs(percent)}%`;
  const direction = toCents < fromCents ? 'less' : 'more';
  return `That's ${amount} ${direction} than ${formatPrice(fromCents)}. Is ${formatPrice(toCents)} right?`;
}

/** "Foodz Admin changed the price to $13.49 at 4:03 pm. Check it, then try again." */
export const priceMovedWords = (byName: string, cents: number, at: Date, zone: string, now: Date) =>
  `${byName} changed the price to ${formatPrice(cents)} ${atOrOnWords(at, zone, now)}. Check it, then try again.`;

/** IMPACT_CHANGED on a hide: the unpaid orders moved while the dialog was open. */
export function unpaidMovedWords(
  paid: readonly string[],
  added: readonly string[],
  title: string,
): string {
  const parts: string[] = [];
  if (paid.length === 1) {
    parts.push(`Order ${paid[0]} was paid while you were deciding. It reaches the board as usual.`);
  } else if (paid.length > 1) {
    parts.push(
      `Orders ${andList(paid)} were paid while you were deciding. They reach the board as usual.`,
    );
  }
  if (added.length === 1) {
    parts.push(`Order ${added[0]} is now waiting for card payment with ${title}.`);
  } else if (added.length > 1) {
    parts.push(`Orders ${andList(added)} are now waiting for card payment with ${title}.`);
  }
  parts.push('Check the list, then try again.');
  return parts.join(' ');
}

/** "Mango Sticky Rice is sold out on the board. Put it back on the menu sold out, or ask the kitchen first?" */
export const soldOutConfirmWords = (title: string) =>
  `${title} is sold out on the board. Put it back on the menu sold out, or ask the kitchen first?`;

/** "Taylor Brooks changed the Korean order at 4:41 pm. Review it, then save again." */
export const staleOrderWords = (
  byName: string,
  cuisine: Cuisine,
  at: Date,
  zone: string,
  now: Date,
) =>
  `${byName} changed the ${cuisineWords(cuisine)} order ${atOrOnWords(at, zone, now)}. Review it, then save again.`;

/** A tab-order save whose dishes changed meanwhile (a put on or a hide). */
export const ORDER_MEMBERS_WORDS =
  'The dishes on this tab changed meanwhile. Review the order, then save again.';

/** "Taylor Brooks saved the Korean order at 4:41 pm." */
export const lastOrderSaveWords = (
  byName: string,
  cuisine: Cuisine,
  at: Date,
  zone: string,
  now: Date,
) => `${byName} saved the ${cuisineWords(cuisine)} order ${atOrOnWords(at, zone, now)}.`;

/** "Taylor Brooks changed Kimchi at 5:42 pm (Description, Photos). Review the change, then save again." */
export function staleVersionWords(
  facts: { byName: string; title: string; at: Date; fields: readonly string[] },
  zone: string,
  now: Date,
): string {
  const fields = facts.fields.length > 0 ? ` (${fieldsWords(facts.fields)})` : '';
  return `${facts.byName} changed ${facts.title} ${atOrOnWords(facts.at, zone, now)}${fields}. Review the change, then save again.`;
}

/** "Bulgogi has been ordered 1 time, so it's kept for receipts and ratings. Hide it instead." */
export const wasOrderedWords = (title: string, count: number) =>
  `${title} has been ordered ${plural(count, 'time')}, so it's kept for receipts and ratings. Hide it instead.`;

/** "Korean BBQ weekend (live) features Bulgogi. Take it out there first." */
export function inCampaignWords(
  title: string,
  campaigns: readonly { title: string; statusWords: string }[],
): string {
  const [first, ...rest] = campaigns;
  if (!first) return `A campaign features ${title}. Take it out there first.`;
  const more = rest.length > 0 ? ` and ${plural(rest.length, 'other campaign')}` : '';
  const verb = rest.length > 0 ? 'feature' : 'features';
  return `${first.title} (${first.statusWords.toLowerCase()})${more} ${verb} ${title}. Take it out there first.`;
}

/** "Bulgogi isn't on the menu, so it can't be marked sold out." */
export const notOnMenuSoldOutWords = (title: string) =>
  `${title} isn't on the menu, so it can't be marked sold out.`;

/** INVALID_STATE, by what was asked and the state the dish is in. */
export function stateRefusalWords(
  title: string,
  action: 'put-on' | 'hide' | 'put-back' | 'save' | 'sold-out',
  state: DishState,
): string {
  if (state === 'on') return `${title} is already on the menu.`;
  if (state === 'hidden') {
    return action === 'hide'
      ? `${title} is already hidden.`
      : `${title} is hidden. Put it back instead.`;
  }
  return action === 'put-back'
    ? `${title} is a draft. Put it on the menu instead.`
    : `${title} is a draft, so it isn't on the menu.`;
}

/** An Undo the dish moved away from. */
export function undoRefusalWords(
  step: DishUndoStep,
  title: string,
  cuisine: Cuisine | null,
): string {
  switch (step) {
    case 'put-on':
    case 'put-back':
      return `${title} was hidden meanwhile, so this can't be undone.`;
    case 'hidden':
      return `${title} was put back meanwhile, so this can't be undone.`;
    case 'price':
      return `The price of ${title} changed again since, so this can't be undone.`;
    case 'photo-removed':
      return `${title} changed since, so the photo can't come back this way. Put it back from History.`;
    case 'moved':
      return `${orderName(cuisine)} changed since, so this can't be undone.`;
    case 'sold-out':
    case 'back-on':
    default:
      return `The kitchen changed ${title} again since, so this can't be undone.`;
  }
}

// ------------------------------------------------------------------ notices (§4)

export type SavedAs = 'draft' | 'on' | 'hidden' | 'put-on';

/** "Saved as a draft." · "Changes saved. They're on the site now." · … */
export function savedNotice(as: SavedAs, title: string): string {
  switch (as) {
    case 'draft':
      return 'Saved as a draft.';
    case 'on':
      return "Changes saved. They're on the site now.";
    case 'hidden':
      return `Changes saved. Customers see them when ${title} is put back.`;
    case 'put-on':
    default:
      return `${title} is on the menu.`;
  }
}

export const duplicatedNotice = (title: string) => `${title} is saved as a draft.`;
export const priceNotice = (title: string, cents: number) =>
  `${title} is now ${formatPrice(cents)}.`;
export const putOnNotice = (title: string) => `${title} is on the menu.`;
export const deletedNotice = (title: string) => `${title} is deleted.`;
export const orderSavedNotice = (cuisine: Cuisine) =>
  `${cuisineWords(cuisine)} order saved. Customers see it at the next page load.`;
export const soldOutNotice = (title: string, available: boolean) =>
  available ? `${title} is back on the menu.` : `${title} is marked sold out.`;

const ordersWords = (numbers: readonly string[]) =>
  numbers.length === 1 ? `order ${numbers[0]}` : `orders ${andList(numbers)}`;

/** "Bulgogi is hidden. It's off the menu, and orders 1103 and 1104 are cancelled." */
export function hiddenNotice(
  title: string,
  outcome: {
    cancelled: readonly string[];
    paidMeanwhile: readonly string[];
    pending: readonly string[];
  },
): string {
  const parts: string[] = [];
  if (outcome.cancelled.length === 0) {
    parts.push(`${title} is hidden. It's off the menu.`);
  } else {
    const verb = outcome.cancelled.length === 1 ? 'is' : 'are';
    parts.push(
      `${title} is hidden. It's off the menu, and ${ordersWords(outcome.cancelled)} ${verb} cancelled.`,
    );
  }
  if (outcome.paidMeanwhile.length > 0) {
    const one = outcome.paidMeanwhile.length === 1;
    const orders = ordersWords(outcome.paidMeanwhile);
    parts.push(
      `${orders.charAt(0).toUpperCase()}${orders.slice(1)} ${one ? 'was' : 'were'} paid meanwhile, so ${one ? 'it reaches' : 'they reach'} the board as usual.`,
    );
  }
  if (outcome.pending.length > 0) {
    parts.push(
      `We couldn't reach the payment service for ${ordersWords(outcome.pending)}. We'll keep trying to cancel ${outcome.pending.length === 1 ? 'it' : 'them'}.`,
    );
  }
  return parts.join(' ');
}

/**
 * "Mango Sticky Rice is back on the menu." or "Mango Sticky Rice is back, still sold out: Alex Kim
 * marked it on Fri, Oct 30. Turn it back on from the order board."
 */
export function putBackNotice(
  title: string,
  stillSoldOut: { byName: string | null; since: Date | null } | null,
  zone: string,
  now: Date,
): string {
  if (!stillSoldOut) return `${title} is back on the menu.`;
  const when = stillSoldOut.since ? ` ${atOrOnWords(stillSoldOut.since, zone, now)}` : '';
  const who = stillSoldOut.byName
    ? `${stillSoldOut.byName} marked it${when}`
    : `It was marked${when}`;
  return `${title} is back, still sold out: ${who}. Turn it back on from the order board.`;
}

// ------------------------------------------------------------------ the 10-second Undo (§4.9)

/** The button's name: "Undo hiding Bulgogi". */
export function undoLabel(step: DishUndoStep, title: string): string {
  switch (step) {
    case 'put-on':
      return `Undo putting ${title} on the menu`;
    case 'hidden':
      return `Undo hiding ${title}`;
    case 'put-back':
      return `Undo putting ${title} back`;
    case 'price':
      return `Undo the price change for ${title}`;
    case 'photo-removed':
      return 'Undo removing the photo';
    case 'moved':
      return 'Undo save';
    case 'sold-out':
      return `Undo marking ${title} sold out`;
    case 'back-on':
    default:
      return `Undo putting ${title} back on`;
  }
}

/** The strip under the header: "Hidden just now." */
export const UNDO_STRIP_WORDS: Record<DishUndoStep, string> = {
  'put-on': 'On the menu just now.',
  hidden: 'Hidden just now.',
  'put-back': 'Put back just now.',
  price: 'Price changed just now.',
  'photo-removed': 'Photo removed just now.',
  moved: 'Saved just now.',
  'sold-out': 'Marked sold out just now.',
  'back-on': 'Back on the menu just now.',
};

/** What an Undo did. `result` is the dish's state after it. */
export function undoneNotice(
  step: DishUndoStep,
  facts: {
    title: string;
    cuisine: Cuisine | null;
    result: DishState | null;
    priceCents?: number;
    cancelled?: readonly string[];
  },
): string {
  switch (step) {
    case 'put-on':
      if (facts.result === 'draft') return `${facts.title} is back to a draft.`;
      return facts.result === 'hidden'
        ? `${facts.title} was ordered or saved in the meantime, so it's hidden rather than a draft.`
        : `${facts.title} is hidden again.`;
    case 'put-back':
      return `${facts.title} is hidden again.`;
    case 'hidden': {
      const cancelled = facts.cancelled ?? [];
      if (cancelled.length === 0) return `${facts.title} is back on the menu.`;
      const orders = ordersWords(cancelled);
      const stay = cancelled.length === 1 ? 'stays' : 'stay';
      return `${facts.title} is back on the menu. ${orders.charAt(0).toUpperCase()}${orders.slice(1)} ${stay} cancelled.`;
    }
    case 'price':
      return `${facts.title} is ${formatPrice(facts.priceCents ?? 0)} again.`;
    case 'photo-removed':
      return `The photo is back on ${facts.title}.`;
    case 'moved':
      return `${orderName(facts.cuisine)} is back as it was.`;
    case 'sold-out':
      return `${facts.title} can be ordered again.`;
    case 'back-on':
    default:
      return `${facts.title} is sold out again.`;
  }
}

// ------------------------------------------------------------------ history (§5.4, design 5)

export const FIELD_LABELS: Record<string, string> = {
  title: 'Name',
  slug: 'Address',
  description: 'Description',
  cuisine: 'Category',
  priceCents: 'Price',
  prepMinutes: 'Prep time',
  flavors: 'Extra flavors',
  tags: 'Tags',
  isSpecial: 'Special',
  photos: 'Photos',
};

const FIELD_ORDER = Object.keys(FIELD_LABELS);

/** "Name, Description" in the form's order. */
export const fieldsWords = (fields: readonly string[]) =>
  fields
    .toSorted((a, b) => FIELD_ORDER.indexOf(a) - FIELD_ORDER.indexOf(b))
    .map((field) => FIELD_LABELS[field] ?? field)
    .join(', ');

const TAG_WORDS: Record<string, string> = {
  VEGETARIAN: 'Vegetarian',
  VEGAN: 'Vegan',
  SPICY: 'Spicy',
};

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

function listChangeWords(
  label: string,
  before: string[],
  after: string[],
  words = (v: string) => v,
) {
  const added = after.filter((item) => !before.includes(item)).map(words);
  const removed = before.filter((item) => !after.includes(item)).map(words);
  const parts: string[] = [];
  if (added.length > 0) parts.push(`added ${andList(added)}`);
  if (removed.length > 0) parts.push(`removed ${andList(removed)}`);
  if (parts.length === 0) parts.push('reordered');
  return `${label}: ${parts.join(', ')}`;
}

/** The detail lines of a `saved` entry: lists and values; the name and description go to Compare. */
export function savedDetails(changes: Record<string, unknown>): string[] {
  const details: string[] = [];
  for (const field of FIELD_ORDER) {
    const pair = changes[field];
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [before, after]: unknown[] = pair;
    switch (field) {
      case 'flavors':
        details.push(listChangeWords('Extra flavors', asStrings(before), asStrings(after)));
        break;
      case 'tags':
        details.push(
          listChangeWords(
            'Tags',
            asStrings(before),
            asStrings(after),
            (tag) => TAG_WORDS[tag] ?? tag,
          ),
        );
        break;
      case 'cuisine':
        details.push(`Category ${storedCuisineWords(before)} → ${storedCuisineWords(after)}`);
        break;
      case 'prepMinutes':
        details.push(`Prep time ${String(before)} → ${String(after)} min`);
        break;
      case 'priceCents':
        details.push(`Price ${formatPrice(Number(before))} → ${formatPrice(Number(after))}`);
        break;
      case 'isSpecial':
        details.push(`Special: ${after ? 'on' : 'off'}`);
        break;
      case 'slug':
        details.push(`Address /menu/${String(before)} → /menu/${String(after)}`);
        break;
      default:
        break;
    }
  }
  return details;
}

export interface HistoryFactsForWords {
  kind: DishHistoryKind;
  changes: Record<string, unknown>;
  /** Already masked and worded by `actorWords`. */
  by: string;
  source: string | null;
  /** For `undone`: the step it reversed and that step's changes. */
  of?: { kind: DishHistoryKind; changes: Record<string, unknown> } | null;
}

const num = (value: unknown) => (typeof value === 'number' ? value : Number(value ?? 0));
const str = (value: unknown) => (typeof value === 'string' ? value : '');

function orderNumbers(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((order) =>
    order && typeof order === 'object' && 'number' in order ? [String(order.number)] : [],
  );
}

const SOURCE_WORDS: Record<string, string> = {
  'menu-admin': ' (from the menu admin)',
  refusal: ' (from a refused order)',
};

/** One History entry's sentence and detail lines. */
export function historyWords(facts: HistoryFactsForWords): { words: string; details: string[] } {
  const c = facts.changes;
  const by = facts.by;
  switch (facts.kind) {
    case 'seeded':
      return { words: 'Created by the seed', details: [] };
    case 'created':
      return { words: `Created by ${by}`, details: [] };
    case 'duplicated':
      return {
        words: `Duplicated from ${str(c.fromTitle) || 'another dish'} by ${by}`,
        details: [],
      };
    case 'saved': {
      const fields = Object.keys(c).filter((field) => field !== 'slug');
      return {
        words: `${fieldsWords(fields.length > 0 ? fields : Object.keys(c))} · ${by}`,
        details: savedDetails(c),
      };
    }
    case 'address-changed':
      return { words: `Address /menu/${str(c.from)} → /menu/${str(c.to)} · ${by}`, details: [] };
    case 'photo-added':
      return {
        words: `Photo added${num(c.position) === 1 ? ' (cover)' : ''} · ${by}`,
        details: [],
      };
    case 'photo-removed':
      return { words: `Photo removed · ${by}`, details: [] };
    case 'photo-restored':
      return { words: `Photo put back · ${by}`, details: [] };
    case 'photo-cover':
      return { words: `New cover photo · ${by}`, details: [] };
    case 'price-changed':
      return {
        words: `Price ${formatPrice(num(c.from))} → ${formatPrice(num(c.to))} · ${by}`,
        details: [],
      };
    case 'put-on':
      return { words: `Put on the menu · ${by}`, details: [] };
    case 'hidden': {
      const reason = str(c.reason);
      const cancelled = orderNumbers(c.cancelledOrders);
      return {
        words: `${reason ? `Hidden: ${reason}` : 'Hidden'} · ${by}`,
        details:
          cancelled.length > 0
            ? [
                `Cancelled unpaid ${cancelled.length === 1 ? 'order' : 'orders'} ${andList(cancelled)}`,
              ]
            : [],
      };
    }
    case 'put-back':
      return { words: `Put back · ${by}${c.keptSoldOut ? ' · still sold out' : ''}`, details: [] };
    case 'sold-out':
      return { words: `Sold out · ${by}${SOURCE_WORDS[facts.source ?? ''] ?? ''}`, details: [] };
    case 'back-on':
      return {
        words: `Back on the menu · ${by}${SOURCE_WORDS[facts.source ?? ''] ?? ''}`,
        details: [],
      };
    case 'moved':
      return {
        words: `Moved to ${ordinal(num(c.position))} in ${storedCuisineWords(c.cuisine)} · ${by}`,
        details: [],
      };
    case 'undone':
    default:
      return { words: `${undoneSentence(facts)} · ${by} (undo)`, details: [] };
  }
}

function undoneSentence(facts: HistoryFactsForWords): string {
  const of = facts.of;
  const result = str(facts.changes.result);
  if (!of) return 'Undone';
  switch (of.kind) {
    case 'price-changed':
      return `Price ${formatPrice(num(of.changes.to))} → ${formatPrice(num(of.changes.from))}`;
    case 'put-on':
      return result === 'draft' ? 'Back to a draft' : 'Hidden';
    case 'put-back':
      return 'Hidden';
    case 'hidden':
      return 'Put back';
    case 'photo-removed':
      return 'Photo put back';
    case 'moved':
      return `${storedCuisineWords(of.changes.cuisine)} order put back as it was`;
    case 'sold-out':
      return 'Back on the menu';
    case 'back-on':
      return 'Sold out';
    default:
      return 'Undone';
  }
}

// ------------------------------------------------------------------ what a change does (§5.7)

export const line = (
  kind: ImpactLineKind,
  words: string,
  tone: 'info' | 'warning' = 'info',
  link: ImpactLine['link'] = null,
): ImpactLine => ({ kind, tone, words, link });

export const OPEN_CAMPAIGN_WORDS = 'Open campaign';
export const OPEN_CARTS_NOTE =
  'Counted from carts that checked their total in the last 30 minutes.';
export const OPEN_CARTS_UNKNOWN = "We can't count open carts right now.";

/** "3 open carts hold Gimbap. Counted from carts that checked their total in the last 30 minutes." */
export function openCartsWords(count: number | null, title: string): string {
  if (count === null) return OPEN_CARTS_UNKNOWN;
  const lead =
    count === 0
      ? `No open cart holds ${title}.`
      : `${plural(count, 'open cart')} ${count === 1 ? 'holds' : 'hold'} ${title}.`;
  return `${lead} ${OPEN_CARTS_NOTE}`;
}

/** "3 carts open in the last 30 minutes chose it." */
export function flavorCartsWords(count: number | null): string {
  if (count === null) return OPEN_CARTS_UNKNOWN;
  if (count === 0) return 'No cart open in the last 30 minutes chose it.';
  return `${plural(count, 'cart')} open in the last 30 minutes chose it.`;
}

export const IMPACT_WORDS = {
  priceSite: (title: string, from: number, to: number) =>
    `${title} goes from ${formatPrice(from)} to ${formatPrice(to)} on the next page load: the menu, its page, Home and campaign banners.`,
  priceCarts: (from: number, to: number) =>
    `Carts show 'Now ${formatPrice(to)} (was ${formatPrice(from)})' at their next update, which is within a minute while they're open. Checkout stops once to show the new total before anyone pays.`,
  priceUnpaid: (title: string, from: number, numbers: readonly string[]) =>
    numbers.length === 1
      ? `1 order waiting for card payment has ${title} at ${formatPrice(from)} (order ${numbers[0]}). It keeps that price.`
      : `${numbers.length} orders waiting for card payment have ${title} at ${formatPrice(from)} (orders ${andList(numbers)}). They keep that price.`,
  pricePlaced: "Orders already placed and receipts don't change.",
  priceHidden: (title: string, to: number) =>
    `${title} is hidden, so customers first see ${formatPrice(to)} when you put it back.`,
  priceInCampaign: (campaign: string, part: 'title' | 'subtitle', from: number) =>
    `${possessive(campaign)} ${part} says '${formatPrice(from)}'. Update it?`,

  hideSite: "Its page will say it isn't on the menu right now.",
  hideCarts: (title: string) =>
    `Carts holding it lose it at their next update, with '${title} is no longer on our menu, so we took it out.'`,
  hidePlaced:
    "Placed orders, receipts and ratings don't change. Orders already on the board stay there.",
  hideFavorites: (count: number) =>
    `${plural(count, 'customer')} saved it as a favorite. It comes back to their favorites when you put it back.`,
  hideFeatured: (campaign: string, where: string, status: string) =>
    `${campaign} (${where}, ${status.toLowerCase()}) features it. The banner leaves it out while it's hidden.`,
  hideButton: (slug: string, campaign: string, title: string) =>
    `A campaign button links to /menu/${slug} (${campaign}). Customers won't see that button while ${title} is hidden.`,
  hideOrderAgain: "'Order again' leaves it out.",
  hideKitchen: "The kitchen's Sold out list stops showing it.",
  hideUnpaid: (title: string, numbers: readonly string[]) =>
    numbers.length === 1
      ? `1 order waiting for card payment includes ${title} (order ${numbers[0]}).`
      : `${numbers.length} orders waiting for card payment include ${title} (orders ${andList(numbers)}).`,

  backFavorites: (count: number) =>
    `${plural(count, 'customer')} saved it as a favorite. It's back in their favorites.`,
  backSite: (oldAddresses: number) =>
    oldAddresses > 0 ? 'Its page and old addresses work again.' : 'Its page works again.',
  backButton: (campaign: string) => `${possessive(campaign)} button to it shows again.`,
  backSoldOut: (byName: string | null, since: Date | null, zone: string, now: Date) =>
    `It's still sold out${byName ? `: ${byName} marked it` : ''}${since ? ` ${atOrOnWords(since, zone, now)}` : ''}. Customers see it last until the kitchen turns it back on.`,

  onPrice: (cents: number) => `Customers pay ${formatPrice(cents)}.`,
  onPosition: (cuisine: Cuisine, place: number) =>
    `It goes at the end of the ${cuisineWords(cuisine)} tab, ${ordinal(place)} of ${place}.`,
  onAvailable: 'It starts available. The kitchen can mark it sold out on the board.',
  onSpecial: "It's a special, so Home shows it in Today's special offers.",
  onNoPhoto: 'No photo: customers see an empty plate.',
  onNoFlavors: 'No extra flavors.',

  deleteFavorites: (count: number) => `${plural(count, 'customer')} saved it as a favorite.`,
  deleteCampaign: (campaign: string, status: string) =>
    `It's taken out of ${campaign} (${status.toLowerCase()}).`,
  deleteNames: (slug: string, oldAddresses: number) =>
    oldAddresses > 0
      ? `Its name, its address /menu/${slug} and any old addresses become free to use.`
      : `Its name and its address /menu/${slug} become free to use.`,
  deleteOnMenu:
    "It's on the menu now. It leaves the menu at the next page load, and carts lose it at their next update.",

  categoryEnd: (title: string, to: Cuisine) =>
    `${title} goes to the end of the ${cuisineWords(to)} tab.`,
  categoryCode: (code: string, off: string, from: Cuisine, title: string, to: Cuisine) =>
    `${code} gives ${off} off ${cuisineWords(from)} dishes. Moving ${title} to ${cuisineWords(to)} takes it out of ${code}.`,
  categoryFeatured: (campaign: string, title: string) => `${campaign} features ${title}.`,

  flavorCarts: (flavor: string, title: string) =>
    `Carts that chose ${flavor} lose it at their next update, with '${flavor} isn't offered for ${title} any more, so we took it off.' Orders already placed keep it.`,
  flavorRenamed: "Renaming takes it off carts that chose it. The new name isn't picked for them.",
} as const;
