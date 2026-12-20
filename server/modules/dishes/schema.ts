import { z } from 'zod';
import {
  CREDIT_SOURCES,
  type CreditLine,
  type CreditSource,
  parseCreditLink,
  USABLE_LICENSES,
  type UsableLicense,
} from '@/lib/photo-credit';
import { Cuisine } from '@/server/db/enums';
import type { AppErrorCode } from '@/server/errors';
import { cleanLine, cleanText, codePoints } from '@/server/modules/promotions/text-input';
import { stepUpInput } from '@/server/modules/staff/schema';

/*
 * F12.5 menu admin: the contract as code (docs/features/F12.5/contract.md §2, §4, §5). Inputs are
 * strict; every instant crossing to the browser is ISO with Z; every word the screens show comes
 * from the server (text.ts). Money is integer cents.
 */

export { CREDIT_SOURCES, USABLE_LICENSES };
export type { CreditLine, CreditSource, UsableLicense };

export const DISH_STATES = ['draft', 'on', 'hidden'] as const;
export type DishState = (typeof DISH_STATES)[number];

export const DISH_TAGS = ['VEGETARIAN', 'VEGAN', 'SPICY'] as const;
export type DishTag = (typeof DISH_TAGS)[number];

/** In the input only, so the server words the refusal (design B1). Never stored. */
export const REFUSED_LICENSES = [
  'CC_BY_SA',
  'CC_BY_NC',
  'CC_BY_ND',
  'ALL_RIGHTS_RESERVED',
  'UNKNOWN',
] as const;
export type RefusedLicense = (typeof REFUSED_LICENSES)[number];
export const CREDIT_LICENSES = [...USABLE_LICENSES, ...REFUSED_LICENSES] as const;
export type CreditLicense = (typeof CREDIT_LICENSES)[number];

export const DISH_LIMITS = {
  nameMin: 2,
  nameMax: 50,
  slugMin: 2,
  slugMax: 60,
  descriptionMin: 20,
  descriptionMax: 500,
  priceMinCents: 50,
  priceMaxCents: 20_000,
  prepMin: 5,
  prepMax: 90,
  prepDefault: 20,
  flavorsMax: 8,
  flavorMin: 2,
  flavorMax: 40,
  photosMax: 6,
  altMax: 150,
  creditAuthorMax: 60,
  creditTitleMax: 100,
  linkMax: 2048,
  hideReasonMax: 200,
  /** The unpaid orders one hide may name (security S6); 20 are settled inline, the rest queued. */
  hideUnpaidMax: 200,
  hideCancelsInline: 20,
  specialsMax: 6,
  onMenuMax: 100,
  dishesMax: 300,
  photoShortSideMin: 600,
  photoShortSideSoft: 832,
  historyPage: 50,
  listPage: 50,
  /** A removed photo can be put back for this many days (A130.5). */
  photoKeepDays: 30,
  /** The quick actions' Undo (A137.3); shorter only under the test timing flag. */
  undoSeconds: 10,
} as const;

/** The seed's flavors per category, offered as one-tap chips on a new dish (A127.2). */
export const USUAL_FLAVORS: Record<Cuisine, readonly string[]> = {
  KOREAN: ['Gochujang', 'Sesame oil', 'Garlic', 'Spring onion', 'Toasted sesame', 'Soy sauce'],
  THAI: ['Thai chili', 'Thai basil', 'Lime', 'Fish sauce', 'Crushed peanuts', 'Coriander'],
  VIETNAMESE: ['Fresh herbs', 'Lime', 'Sliced chili', 'Nước chấm', 'Hoisin', 'Fried shallots'],
};

/** The field words (design 3.3–3.10). */
export const DISH_FIELD_ERRORS = {
  titleMissing: "Enter the dish's name.",
  titleShort: 'Use at least 2 characters.',
  titleLong: 'Keep the name to 50 characters.',
  slugMissing: 'Enter an address.',
  slugLength: 'Use 2 to 60 characters.',
  slugPattern: 'Addresses use lowercase letters, numbers and hyphens, like pad-thai.',
  description: 'Describe the dish in at least 20 characters.',
  descriptionLong: 'Keep the description to 500 characters.',
  category: 'Choose a category.',
  price: 'Enter a price from $0.50 to $200.00, like 13.99.',
  prep: 'Enter a prep time from 5 to 90 minutes.',
  flavor: 'Each extra flavor needs 2 to 40 characters.',
  flavorsMax: 'A dish can have up to 8 extra flavors.',
  photosMax: 'Dishes can have up to 6 photos.',
  altLong: 'Keep the description to 150 characters.',
  authorMissing: "Enter the author's name.",
  authorLong: 'Keep the author to 60 characters.',
  creditTitleLong: 'Keep the title to 100 characters.',
  link: 'Links must start with https://.',
  notHere: "You can't change that here.",
  hideReasonLong: 'Keep the reason to 200 characters.',
  /** The database's own text rules (security S4); the form's cleaning never reaches them. */
  characters: 'Remove the hidden formatting characters.',
  titleLength: 'Use 2 to 50 characters.',
  descriptionLength: 'Use 20 to 500 characters.',
} as const;

// ------------------------------------------------------------------ text fields

/**
 * A required line with a lower bound: cleaned as F12's text fields are (NFC, control characters
 * to spaces, format characters removed but the joiners), then `min`..`max` code points. Only one
 * word per field: blank, then too short, then too long.
 */
const boundedLine = (
  min: number,
  max: number,
  words: { missing: string; short: string; long: string },
) =>
  z
    .string()
    .max(max * 4 + 400)
    .transform(cleanText)
    .superRefine((value, ctx) => {
      const length = codePoints(value);
      if (length === 0) ctx.addIssue({ code: 'custom', message: words.missing });
      else if (length < min) ctx.addIssue({ code: 'custom', message: words.short });
      else if (length > max) ctx.addIssue({ code: 'custom', message: words.long });
    });

/** A credit link: blank is none; anything else must pass `parseCreditLink` (https only). */
const creditLink = z
  .string()
  .max(DISH_LIMITS.linkMax + 400)
  .transform((value) => value.trim() || null)
  .refine((value) => value === null || parseCreditLink(value) !== null, {
    message: DISH_FIELD_ERRORS.link,
  })
  .transform((value) => (value === null ? null : parseCreditLink(value)));

// ------------------------------------------------------------------ photos and credits (§2.3)

export const photoCreditInput = z
  .object({
    source: z.enum(CREDIT_SOURCES),
    /** Our own photos are credited to "Foodz" whatever is sent. */
    // Blank lines become null, so each also takes null: the service parses the action's output again.
    author: cleanLine(DISH_LIMITS.creditAuthorMax, DISH_FIELD_ERRORS.authorLong).nullable(),
    authorUrl: creditLink.nullable(),
    originalUrl: creditLink.nullable(),
    title: cleanLine(DISH_LIMITS.creditTitleMax, DISH_FIELD_ERRORS.creditTitleLong).nullable(),
    license: z.enum(CREDIT_LICENSES).nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.source !== 'OWN' && value.author === null) {
      ctx.addIssue({ code: 'custom', path: ['author'], message: DISH_FIELD_ERRORS.authorMissing });
    }
  });
export type PhotoCreditInput = z.infer<typeof photoCreditInput>;

const photoText = {
  alt: cleanLine(DISH_LIMITS.altMax, DISH_FIELD_ERRORS.altLong).nullable(),
  decorative: z.boolean(),
  credit: photoCreditInput.nullable(),
};

/** keep: a live photo of this dish; new: the saver's own fresh upload; restore: a removed one. */
export const photoInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('keep'), photoId: z.uuid(), ...photoText }).strict(),
  z.object({ kind: z.literal('new'), uploadId: z.uuid(), ...photoText }).strict(),
  z.object({ kind: z.literal('restore'), photoId: z.uuid(), ...photoText }).strict(),
]);
export type PhotoInput = z.infer<typeof photoInput>;

// ------------------------------------------------------------------ the dish (§4.1)

/**
 * The kitchen's switch is never in the form (H7.1). These names are accepted only to be refused
 * with words, never dropped silently (§2.4).
 */
const KITCHEN_FIELDS = ['isAvailable', 'soldOutAt', 'soldOutBy'] as const;
const kitchenFields = {
  isAvailable: z.unknown().optional(),
  soldOutAt: z.unknown().optional(),
  soldOutBy: z.unknown().optional(),
};

function refuseKitchenFields(value: Record<string, unknown>, ctx: z.RefinementCtx) {
  for (const field of KITCHEN_FIELDS) {
    if (value[field] !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: DISH_FIELD_ERRORS.notHere,
        params: { problem: 'FIELD_NOT_ALLOWED' },
      });
    }
  }
}

export const dishContentInput = z
  .object({
    title: boundedLine(DISH_LIMITS.nameMin, DISH_LIMITS.nameMax, {
      missing: DISH_FIELD_ERRORS.titleMissing,
      short: DISH_FIELD_ERRORS.titleShort,
      long: DISH_FIELD_ERRORS.titleLong,
    }),
    /** Lowercased and trimmed here; pattern and length are rules (problem SLUG_INVALID). */
    slug: z
      .string()
      .max(400)
      .transform((value) => value.trim().toLowerCase()),
    description: boundedLine(DISH_LIMITS.descriptionMin, DISH_LIMITS.descriptionMax, {
      missing: DISH_FIELD_ERRORS.description,
      short: DISH_FIELD_ERRORS.description,
      long: DISH_FIELD_ERRORS.descriptionLong,
    }),
    cuisine: z.enum(Cuisine, { message: DISH_FIELD_ERRORS.category }),
    /** New dishes and drafts only (U2, design question 5). */
    priceCents: z
      .int(DISH_FIELD_ERRORS.price)
      .min(DISH_LIMITS.priceMinCents, DISH_FIELD_ERRORS.price)
      .max(DISH_LIMITS.priceMaxCents, DISH_FIELD_ERRORS.price)
      .optional(),
    prepMinutes: z
      .int(DISH_FIELD_ERRORS.prep)
      .min(DISH_LIMITS.prepMin, DISH_FIELD_ERRORS.prep)
      .max(DISH_LIMITS.prepMax, DISH_FIELD_ERRORS.prep),
    flavors: z
      .array(
        boundedLine(DISH_LIMITS.flavorMin, DISH_LIMITS.flavorMax, {
          missing: DISH_FIELD_ERRORS.flavor,
          short: DISH_FIELD_ERRORS.flavor,
          long: DISH_FIELD_ERRORS.flavor,
        }),
      )
      .max(DISH_LIMITS.flavorsMax, DISH_FIELD_ERRORS.flavorsMax),
    tags: z.array(z.enum(DISH_TAGS)).max(DISH_TAGS.length),
    isSpecial: z.boolean(),
    /** In order; the first is the cover (A130.4). Live photos left out are removed. */
    photos: z.array(photoInput).max(DISH_LIMITS.photosMax, DISH_FIELD_ERRORS.photosMax),
    ...kitchenFields,
  })
  .strict()
  .superRefine(refuseKitchenFields);
export type DishContentInput = z.infer<typeof dishContentInput>;

export const SAVE_DISH_MODES = ['draft', 'put-on', 'save'] as const;
export type SaveDishMode = (typeof SAVE_DISH_MODES)[number];

export const saveDishInput = z
  .object({
    dishId: z.uuid().optional(),
    expectedVersion: z.int().min(1).optional(),
    idempotencyKey: z.uuid(),
    mode: z.enum(SAVE_DISH_MODES),
    content: dishContentInput,
    ...kitchenFields,
  })
  .strict()
  .superRefine((value, ctx) => {
    refuseKitchenFields(value, ctx);
    if (value.dishId && value.expectedVersion === undefined) {
      ctx.addIssue({ code: 'custom', path: ['expectedVersion'], message: 'Required.' });
    }
    if (!value.dishId) {
      if (value.mode === 'save') {
        ctx.addIssue({ code: 'custom', path: ['mode'], message: 'Save a new dish as a draft.' });
      }
      if (value.content.priceCents === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['content', 'priceCents'],
          message: DISH_FIELD_ERRORS.price,
        });
      }
    }
  });
export type SaveDishInput = z.infer<typeof saveDishInput>;

export const dishIdInput = z.object({ dishId: z.uuid() }).strict();
export const dishRef = z.object({ dishId: z.uuid(), idempotencyKey: z.uuid() }).strict();
export const dishFormContextInput = z.object({}).strict();

export const changeDishPriceInput = z
  .object({
    dishId: z.uuid(),
    /** The price the dialog showed ("Now $12.99"); another current price answers IMPACT_CHANGED. */
    fromPriceCents: z.int().min(0),
    priceCents: z
      .int(DISH_FIELD_ERRORS.price)
      .min(DISH_LIMITS.priceMinCents, DISH_FIELD_ERRORS.price)
      .max(DISH_LIMITS.priceMaxCents, DISH_FIELD_ERRORS.price),
    /** A126.4: must be true when the change is more than 50% either way. */
    largeChangeConfirmed: z.boolean().default(false),
    stepUp: stepUpInput.optional(),
    idempotencyKey: z.uuid(),
  })
  .strict();
export type ChangeDishPriceInput = z.input<typeof changeDishPriceInput>;

export const hideDishInput = z
  .object({
    dishId: z.uuid(),
    reason: cleanLine(DISH_LIMITS.hideReasonMax, DISH_FIELD_ERRORS.hideReasonLong)
      .nullable()
      .default(null),
    /** CP2: true or false when card orders waiting for payment hold the dish; null otherwise. */
    kitchenCanMake: z.boolean().nullable(),
    /** The unpaid orders the dialog listed; another set answers IMPACT_CHANGED. */
    expectedUnpaidOrderIds: z.array(z.uuid()).max(DISH_LIMITS.hideUnpaidMax),
    idempotencyKey: z.uuid(),
  })
  .strict();
export type HideDishInput = z.input<typeof hideDishInput>;

export const putDishBackInput = z
  .object({ dishId: z.uuid(), keepSoldOut: z.boolean().default(false), idempotencyKey: z.uuid() })
  .strict();
export type PutDishBackInput = z.input<typeof putDishBackInput>;

export const deleteDishInput = z
  .object({ dishId: z.uuid(), expectedVersion: z.int().min(1) })
  .strict();
export type DeleteDishInput = z.input<typeof deleteDishInput>;

export const saveMenuOrderInput = z
  .object({
    cuisine: z.enum(Cuisine),
    /** Every dish on the menu in that tab, each once, in the new order. */
    orderedIds: z.array(z.uuid()).min(1).max(DISH_LIMITS.onMenuMax),
    expectedOrderVersion: z.int().min(1),
    idempotencyKey: z.uuid(),
  })
  .strict();
export type SaveMenuOrderInput = z.input<typeof saveMenuOrderInput>;

export const setDishSoldOutInput = z
  .object({ dishId: z.uuid(), available: z.boolean(), idempotencyKey: z.uuid() })
  .strict();
export type SetDishSoldOutInput = z.input<typeof setDishSoldOutInput>;

export const undoDishInput = z.object({ eventId: z.uuid() }).strict();
export const cropMenuPhotoInput = z.object({ uploadId: z.uuid() }).strict();

// ------------------------------------------------------------------ problems (§2, §4.1)

export const DISH_PROBLEM_CODES = [
  'NAME_TAKEN',
  'SLUG_INVALID',
  'SLUG_TAKEN',
  'SLUG_WAS_USED',
  'PRICE_OUT_OF_RANGE',
  'TOO_MANY_FLAVORS',
  'FLAVOR_DUPLICATE',
  'TOO_MANY_PHOTOS',
  'PHOTO_NOT_READY',
  'PHOTO_NOT_USABLE',
  'PHOTO_DESCRIPTION_REQUIRED',
  'PHOTO_CREDIT_REQUIRED',
  'LICENSE_NOT_ALLOWED',
  'CREDIT_LINK_INVALID',
  'TOO_MANY_SPECIALS',
  'FIELD_NOT_ALLOWED',
] as const;
export type DishProblemCode = (typeof DISH_PROBLEM_CODES)[number];

export interface DishProblem {
  /** The form field: 'title', 'slug', 'flavors.2', 'photos.1.alt', 'photos.1.credit.license', … */
  field: string;
  code: DishProblemCode;
  words: string;
  /** NAME_TAKEN, SLUG_TAKEN: the dish that holds it ("Open Phở Bò"). */
  link?: { dishId: string; title: string };
  /** SLUG_TAKEN: a free address ("kimchi-2"). */
  suggestion?: string;
}

/** What `menu_item_events.kind` holds (§1.5). */
export const DISH_HISTORY_KINDS = [
  'seeded',
  'created',
  'duplicated',
  'saved',
  'address-changed',
  'photo-added',
  'photo-removed',
  'photo-restored',
  'photo-cover',
  'price-changed',
  'put-on',
  'hidden',
  'put-back',
  'sold-out',
  'back-on',
  'moved',
  'undone',
] as const;
export type DishHistoryKind = (typeof DISH_HISTORY_KINDS)[number];

export const UNDO_STEPS = [
  'put-on',
  'hidden',
  'put-back',
  'price',
  'photo-removed',
  'moved',
  'sold-out',
  'back-on',
] as const;
export type DishUndoStep = (typeof UNDO_STEPS)[number];

// ------------------------------------------------------------------ shared pieces (§5)

export interface SoldOutView {
  /** Null for a mark with no time (an old row); it counts as before today. */
  since: string | null;
  byName: string | null;
  byRole: 'kitchen' | 'admin' | 'support' | null;
  /** Marked before today's opening (U11, U18). */
  beforeToday: boolean;
  /** Whole store days since (A121.3: "(4 days)"); 0 today. */
  days: number;
  /** "Sold out since 6:10 pm · Alex Kim (Kitchen)" · "Sold out since Mon, Dec 7 (4 days) · Alex Kim (Kitchen)" */
  words: string;
  spoken: string;
}

export interface HiddenView {
  since: string;
  byName: string | null;
  /** Staff only; never in any storefront payload. */
  reason: string | null;
  /** "Hidden since Sat, Oct 31 · Foodz Admin · Out of season" */
  words: string;
}

export type DishFlagKind = 'noPhoto' | 'creditMissing' | 'creditMissingNew' | 'oldSoldOut';
export interface DishFlag {
  kind: DishFlagKind;
  /** The table's short words ("No photo", "Credit missing", "Sold out 4 days"). */
  short: string;
  /** The sentence (A121.3, design 1.4), also the table's sr-only text. */
  words: string;
}

export interface DishActions {
  open: true;
  /** On the menu. */
  viewOnSite: boolean;
  duplicate: boolean;
  /** ADMIN, has been on the menu. */
  changePrice: boolean;
  /** ADMIN, on the menu, available. */
  markSoldOut: boolean;
  /** ADMIN, on the menu, sold out. */
  backOn: boolean;
  /** On the menu. */
  hide: boolean;
  /** Hidden. */
  putBack: boolean;
  /** Draft. */
  putOn: boolean;
  /** ADMIN (the server still refuses an ordered dish). */
  delete: boolean;
  /** The demo admin: everything above false except open and viewOnSite. */
  readOnly: boolean;
}

export interface DishUndo {
  eventId: string;
  /** The database's deadline (design [BE] 6). */
  until: string;
  /**
   * The database's clock when it answered, read with `until`: the time left is `until − at`,
   * counted on the screen from when the action was sent (F12 N14).
   */
  at: string;
  step: DishUndoStep;
  /** "Undo hiding Bulgogi" */
  label: string;
}

// ------------------------------------------------------------------ the list (§5.1)

export const DISH_TABS = ['on', 'soldout', 'hidden', 'drafts', 'all'] as const;
export type DishTab = (typeof DISH_TABS)[number];
export const DISH_FIXES = ['no-photo', 'no-credit', 'old-sold-out'] as const;
export type DishFix = (typeof DISH_FIXES)[number];
export const DISH_SORTS = [
  'menu',
  'name',
  'price',
  'edited',
  'orders',
  'rating',
  'sold-out-longest',
] as const;
export type DishSort = (typeof DISH_SORTS)[number];

/** Every field defaults, so `dishesListAction({})` works; bad values fall back (F12 deviation 17). */
export const dishesQueryInput = z
  .object({
    tab: z.enum(DISH_TABS).default('on').catch('on'),
    /** Two characters at least to search; one lists the tab unfiltered. Longer than 200 is refused. */
    q: z.string().max(200).default(''),
    cuisine: z.enum(Cuisine).nullable().default(null).catch(null),
    special: z.boolean().default(false).catch(false),
    tags: z.array(z.enum(DISH_TAGS)).max(3).default([]).catch([]),
    fix: z.enum(DISH_FIXES).nullable().default(null).catch(null),
    /** Default: `menu`, or `sold-out-longest` on the soldout tab. */
    sort: z.enum(DISH_SORTS).optional().catch(undefined),
    dir: z.enum(['asc', 'desc']).default('asc').catch('asc'),
    page: z.int().min(1).max(10).default(1).catch(1),
  })
  .strict();
export type DishesQuery = z.infer<typeof dishesQueryInput>;
/** The list read by GET: what was searched for goes through POST, never into an address. */
export const dishesListInput = dishesQueryInput.omit({ q: true });
export type DishesQueryInput = z.input<typeof dishesQueryInput>;

export interface DishRow {
  id: string;
  title: string;
  slug: string;
  /** With a search that matched an old address. */
  matchedOldSlug: string | null;
  cuisine: Cuisine;
  priceCents: number;
  coverUrl: string | null;
  state: DishState;
  /** "On the menu" · "Hidden" · "Draft · never on the menu" */
  stateWords: string;
  /** "On the menu. Sold out since 6:10 pm, by Alex Kim, Kitchen." (design 1.4) */
  stateSpoken: string;
  soldOut: SoldOutView | null;
  hidden: HiddenView | null;
  isSpecial: boolean;
  tags: DishTag[];
  ratingAvg: number;
  ratingCount: number;
  orderedCount: number;
  photoCount: number;
  flags: DishFlag[];
  /** "Taylor Brooks" · "the seed" */
  editedBy: string;
  editedAt: string;
  /** Another person's change in the last 60 s (A121.4); never the viewer's own. */
  changedJustNow: { byName: string; at: string } | null;
  /** "3rd in Korean" (dishes on the menu); null otherwise. */
  positionWords: string | null;
  version: number;
  actions: DishActions;
  /** The viewer's own undoable step on this dish, while it lasts. */
  undo: DishUndo | null;
}

export interface DishesPage {
  serverNow: string;
  /** The store's latest opening at or before now; null when it has no opening hours. */
  todayOpensAt: string | null;
  query: DishesQuery & { sort: DishSort };
  rows: DishRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: 50;
  /** Follow the search and filters, not the tab (design 1.5). */
  counts: { on: number; soldOut: number; hidden: number; drafts: number; all: number };
  /** Dishes on the menu only, whatever the search (A121.3, design 1.3); null when not counted. */
  problems: {
    noPhoto: number;
    noCredit: number;
    oldSoldOut: number;
    oldSoldOutDays: number;
  } | null;
  /** "Did you mean Bulgogi?" */
  didYouMean: string | null;
  /** "No dish on the menu matches "mango". 1 hidden dish does." */
  otherTabMatches: { tab: DishTab; count: number; words: string } | null;
  /** Per cuisine, dishes on the menu: the group headers "Korean · 12 on the menu". */
  onMenuByCuisine: Record<Cuisine, number>;
  readOnly: boolean;
}

// ------------------------------------------------------------------ the form's context (§5.2)

export interface DishFormContext {
  serverNow: string;
  /** The store's latest opening at or before now; null when it has no opening hours. */
  todayOpensAt: string | null;
  limits: typeof DISH_LIMITS;
  usualFlavors: Record<Cuisine, readonly string[]>;
  /** "Copy from another dish": dishes with extras, any state, by title. */
  flavorSources: { id: string; title: string; flavors: string[] }[];
  /** For the Special lines (design 3.5). */
  specials: { count: number; names: string[] };
  onMenuCount: number;
  dishCount: number;
  /** For a new dish: ADMIN and CONTENT_EDITOR. */
  canSetPrice: boolean;
  readOnly: boolean;
}

// ------------------------------------------------------------------ a dish (§5.3)

export interface PhotoCreditView {
  source: CreditSource;
  author: string;
  authorUrl: string | null;
  originalUrl: string | null;
  title: string | null;
  license: UsableLicense | null;
}

export type PhotoMadeAs = 'cutout' | 'circle' | 'seeded';

export interface PhotoView {
  id: string;
  url: string;
  position: number;
  alt: string | null;
  decorative: boolean;
  credit: PhotoCreditView | null;
  madeAs: PhotoMadeAs;
  uploadId: string | null;
  width: number | null;
  height: number | null;
  /** Short side under 832 px (A130.2). */
  soft: boolean;
  addedByName: string | null;
  addedAt: string;
  /**
   * "Cut-out · added by Taylor Brooks · 4:48 pm" · "From the original design file" · "Cut-out ·
   * added by the seed" (a seeded photo with its credit).
   */
  madeWords: string;
  /**
   * The line customers read under the gallery, as parts; null for our own photos and seeded ones
   * of unknown source. A seeded photo's stored credit can't be changed: send `credit: null` for it.
   */
  creditLine: CreditLine | null;
}

/** What a stale save is shown beside its own values for Compare (A137.4). */
export interface DishContentView {
  title: string;
  slug: string;
  description: string;
  cuisine: Cuisine;
  priceCents: number;
  prepMinutes: number;
  flavors: string[];
  tags: DishTag[];
  isSpecial: boolean;
  photos: PhotoView[];
}

export interface DishEditorView extends DishContentView {
  serverNow: string;
  /** The store's latest opening at or before now; null when it has no opening hours. */
  todayOpensAt: string | null;
  id: string;
  version: number;
  state: DishState;
  oldSlugs: { slug: string; until: string }[];
  /** First put on the menu; null for a draft. */
  firstOnMenuAt: string | null;
  onMenuSince: string | null;
  soldOut: SoldOutView | null;
  hidden: HiddenView | null;
  /** The price can't change in the form: has been on the menu (U2). */
  priceLocked: boolean;
  /** "Ask an admin to change the price." for CONTENT_EDITOR; null for ADMIN (who gets Change price…). */
  priceLockedWords: string | null;
  orderedCount: number;
  favoritesCount: number;
  specials: { count: number; names: string[] };
  flags: DishFlag[];
  /** "/menu/japchae · v4 · edited by Taylor Brooks at 5:12 pm" · "v1 · created by the seed" */
  headerLine: string;
  stateWords: string;
  /** CONTENT_EDITOR on a sold-out dish: "The kitchen and admins change this on the order board." */
  soldOutNote: string | null;
  createdByName: string | null;
  editedByName: string;
  editedAt: string;
  /** The modes a save may use now (§4.2). */
  saveModes: SaveDishMode[];
  actions: DishActions;
  undo: DishUndo | null;
}

// ------------------------------------------------------------------ history (§5.4)

export const dishHistoryInput = z
  .object({ dishId: z.uuid(), cursor: z.string().max(200).optional() })
  .strict();

export interface DishHistoryEntry {
  id: string;
  kind: DishHistoryKind;
  /** "Price $12.99 → $13.99 · Foodz Admin" · "Description · Taylor Brooks" · "Hidden: Beef supplier, back in spring · Foodz Admin" */
  words: string;
  /** "Extra flavors: added Garlic, removed Sesame oil" · "Cancelled unpaid orders 1103 and 1104" */
  details: string[];
  at: string;
  /** "Fri, Dec 11" and "4:50 pm" in store time. */
  dayWords: string;
  timeWords: string;
  /** Masked for the demo admin. */
  byName: string;
  byRole: string | null;
  fields: string[];
  /** Name and description only: their full old and new text, for Compare and "Use this text". */
  compare: { field: 'title' | 'description'; old: string; new: string }[];
  /** A price cut: "Code checked". */
  stepUpPassed: boolean;
  /** This entry is an undo: "(undo)". */
  undo: boolean;
  version: number | null;
  photo: { photoId: string; url: string; restorable: boolean; words: string | null } | null;
}

export interface DishHistoryPage {
  dishId: string;
  entries: DishHistoryEntry[];
  /** Opaque (at, id) of the last entry; null at the end. */
  nextCursor: string | null;
}

// ------------------------------------------------------------------ put a photo back (§5.5)

export const photoRestoreInput = z.object({ dishId: z.uuid(), photoId: z.uuid() }).strict();

/** Nothing is written: the photo goes back through the next save as a `restore` entry (design B2). */
export interface PhotoRestoreView {
  kind: 'restore';
  photo: PhotoView;
  /** "Photo put back from Fri, 5:12 pm. Check its place, then save." */
  note: string;
}

// ------------------------------------------------------------------ the menu order (§5.6)

export const menuOrderInput = z
  .object({ cuisine: z.enum(Cuisine).default('KOREAN').catch('KOREAN') })
  .strict();

export interface MenuOrderRow {
  id: string;
  title: string;
  coverUrl: string | null;
  /** "Sold out today · customers see it last" · "Sold out since Mon, Dec 7 · customers see it last" */
  soldOutWords: string | null;
}

export interface MenuOrderView {
  serverNow: string;
  cuisine: Cuisine;
  orderVersion: number;
  /** Dishes on the menu, in position order (sold-out ones in their place). */
  rows: MenuOrderRow[];
  /** Dishes on the menu per tab: "Korean 12 · Thai 8 · Vietnamese 6". */
  counts: Record<Cuisine, number>;
  /** The last order save: "Taylor Brooks saved the Korean order at 4:41 pm." */
  lastSaved: { byName: string; at: string; words: string } | null;
  readOnly: boolean;
  undo: DishUndo | null;
}

// ------------------------------------------------------------------ what a change does (§5.7)

export const dishChangeInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('price'),
      priceCents: z
        .int(DISH_FIELD_ERRORS.price)
        .min(DISH_LIMITS.priceMinCents, DISH_FIELD_ERRORS.price)
        .max(DISH_LIMITS.priceMaxCents, DISH_FIELD_ERRORS.price),
    })
    .strict(),
  z.object({ kind: z.literal('hide') }).strict(),
  z.object({ kind: z.literal('put-back') }).strict(),
  z.object({ kind: z.literal('put-on') }).strict(),
  z.object({ kind: z.literal('delete') }).strict(),
  z.object({ kind: z.literal('category'), to: z.enum(Cuisine) }).strict(),
  z
    .object({
      kind: z.literal('flavors'),
      removed: z.array(z.string().max(200)).max(DISH_LIMITS.flavorsMax),
      renamed: z
        .array(z.object({ from: z.string().max(200), to: z.string().max(200) }).strict())
        .max(DISH_LIMITS.flavorsMax),
    })
    .strict(),
]);
export const dishImpactInput = z.object({ dishId: z.uuid(), change: dishChangeInput }).strict();
export type DishChange = z.infer<typeof dishChangeInput>;

export type ImpactLineKind =
  | 'site'
  | 'carts'
  | 'checkout'
  | 'unpaid'
  | 'placed'
  | 'favorites'
  | 'campaign-features'
  | 'campaign-button'
  | 'campaign-text'
  | 'code-coverage'
  | 'order-again'
  | 'kitchen-sheet'
  | 'position'
  | 'available'
  | 'special'
  | 'no-photo'
  | 'no-flavors'
  | 'sold-out'
  | 'hidden-price'
  | 'free-names'
  | 'leaves-menu'
  | 'old-addresses';

export interface ImpactLine {
  kind: ImpactLineKind;
  /** Warnings never block (design 4.2). */
  tone: 'info' | 'warning';
  words: string;
  /** "Open campaign" (opens in a new tab, design conflict 27). */
  link: { href: string; words: string } | null;
}

export interface DishImpact {
  dishId: string;
  change: DishChange;
  /** Only the lines that apply, in the design's order. */
  lines: ImpactLine[];
  /** CP2's question, the hide's `expectedUnpaidOrderIds`, and the price's "order 1102". */
  unpaidOrders: { id: string; number: string }[];
  /** Carts that asked for a total in the last 30 minutes (§7); null when they can't be counted. */
  openCarts: { count: number; windowMinutes: 30; words: string } | null;
  /** Price: -90 for $21.99 → $2.19; null otherwise. */
  percentChange: number | null;
  /** Price: more than 50% either way (A126.4). */
  largeChange: boolean;
  /** Price: a cut on a dish that has been on the menu, and the window isn't fresh. */
  stepUpRequired: boolean;
  /** Put back: CP6's question ("Put it back sold out" / "Ask the kitchen first"). */
  soldOutQuestion: { soldOutAt: string; byName: string | null; words: string } | null;
  /** Campaigns the lines name. */
  campaigns: {
    id: string;
    title: string;
    statusWords: string;
    how: 'features' | 'button' | 'text' | 'code';
  }[];
  /** Read before any button (delete: DISH_WAS_ORDERED, DISH_IN_CAMPAIGN; put on: NOT_READY). */
  refusal: {
    code: AppErrorCode;
    words: string;
    missing?: { field: string; words: string }[];
  } | null;
}

// ------------------------------------------------------------------ name and address checks (§5.8)

export const checkDishNameInput = z
  .object({ name: z.string().max(400), dishId: z.uuid().optional() })
  .strict();
export const checkDishAddressInput = z
  .object({ slug: z.string().max(400), dishId: z.uuid().optional() })
  .strict();

export type FieldCheck =
  /** "/menu/japchae is free." */
  | { ok: true; words: string | null }
  /** §2.1–§2.2's words, link and suggestion. */
  | { ok: false; problem: DishProblem };

// ------------------------------------------------------------------ write answers (§4)

export interface SaveDishResult {
  dishId: string;
  version: number;
  state: DishState;
  slug: string;
  replayed: boolean;
  created: boolean;
  /** "Saved as a draft." · "Changes saved. They're on the site now." ·
   *  "Changes saved. Customers see them when Mango Sticky Rice is put back." · "Japchae is on the menu." */
  notice: string;
  /** A saved photo removal or a put on, for the 10-second Undo; null otherwise. */
  undo: DishUndo | null;
  /** The page applies this first (design 3.13). */
  view: DishEditorView;
}

export interface ChangeDishPriceResult {
  dishId: string;
  priceCents: number;
  fromPriceCents: number;
  /** "Gimbap is now $13.99." */
  notice: string;
  undo: DishUndo | null;
  /** The dish's row as it is now, for the list. */
  row: DishRow | null;
  replayed: boolean;
}

/** Put on and put back from a row or the dish page. */
export interface DishStateResult {
  dishId: string;
  state: DishState;
  notice: string;
  undo: DishUndo | null;
  row: DishRow | null;
  replayed: boolean;
}

export interface HideDishResult extends DishStateResult {
  /** Unpaid orders cancelled by "No, cancel them now" (CP2). */
  cancelled: { number: string }[];
  /** Paid at Stripe while the hide ran: placed as usual, and said so. */
  paidMeanwhile: { number: string }[];
  /** Stripe couldn't be reached: retried in the background. */
  pending: { number: string }[];
}

export interface DeleteDishResult {
  dishId: string;
  /** "Copy of Kimchi is deleted." */
  notice: string;
}

export interface SaveMenuOrderResult {
  cuisine: Cuisine;
  orderVersion: number;
  /** "Korean order saved. Customers see it at the next page load." */
  notice: string;
  undo: DishUndo | null;
  replayed: boolean;
}

export interface SetDishSoldOutResult {
  dishId: string;
  title: string;
  available: boolean;
  changed: boolean;
  /** "Kimchi is marked sold out." · "Kimchi is back on the menu." */
  notice: string;
  undo: DishUndo | null;
  row: DishRow | null;
}

export interface UndoDishResult {
  eventId: string;
  step: DishUndoStep;
  dishId: string | null;
  cuisine: Cuisine | null;
  /** "Japchae is back to a draft." · "Bulgogi is back on the menu." · … */
  notice: string;
  state: DishState | null;
  /** A photo removal's Undo is a content write: the dish's new version. */
  version: number | null;
  /** A menu-order Undo: the tab's new order version. */
  orderVersion: number | null;
  row: DishRow | null;
  replayed: boolean;
}

export interface CropMenuPhotoResult {
  uploadId: string;
  status: 'CHECKING';
}

/** What a refusal carries besides its words (`AppError.details`). */
export interface DishRefusalDetails {
  words?: string;
  closeOnly?: boolean;
  problems?: DishProblem[];
  /** STALE_VERSION: the newer values, who saved them and which fields moved. */
  latest?: DishContentView & { version: number; byName: string; at: string; fields: string[] };
  /** STALE_ORDER: the order now. */
  latestOrder?: MenuOrderView;
  /** NOT_READY: what's missing ("Add a description." · "Photo 2 needs a credit."). */
  missing?: { field: string; words: string }[];
  /** IMPACT_CHANGED: the lines as they are now. */
  impact?: DishImpact;
  /** DISH_WAS_ORDERED */
  orderedCount?: number;
  /** DISH_IN_CAMPAIGN */
  campaigns?: { id: string; title: string; statusWords: string }[];
  /** MENU_FULL: the menu's 100 or the 300 in all. */
  limit?: 'menu' | 'all';
  /** SOLD_OUT_CONFIRM_NEEDED */
  soldOutAt?: string;
  byName?: string | null;
  /** INVALID_STATE: the dish's state now. */
  state?: DishState;
  /** STEP_UP_REQUIRED: the action the code is for. */
  action?: 'menu';
  hint?: string;
}
