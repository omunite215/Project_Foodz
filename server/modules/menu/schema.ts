import { z } from 'zod';
import { CampaignPlacement, CouponType, Cuisine, DishTag } from '@/server/db/enums';
import { DISH_SLUG_MAX_LENGTH, DISH_SLUG_PATTERN } from './urls';

/*
 * What the storefront reads: dish cards, dish pages, campaign banners and the store status.
 *
 * Money is always integer cents (1299 is $12.99); the UI formats it. Instants are ISO 8601
 * strings in UTC. Clock times ("HH:MM", 24-hour) are the store's local time.
 */

const cents = z.int().min(0);
const instant = z.iso.datetime();

export const cuisineSchema = z.enum(Cuisine);
export const placementSchema = z.enum(CampaignPlacement);

export const dishSlugSchema = z.string().max(DISH_SLUG_MAX_LENGTH).regex(DISH_SLUG_PATTERN);

// ------------------------------------------------------------------ dishes

/**
 * A running deal on a dish, for the "Ends in ..." badge: the soonest-ending active campaign that
 * features the dish and has a usable coupon. Campaigns without a coupon never set it.
 */
export const dishOfferSchema = z.object({
  campaignId: z.uuid(),
  title: z.string(),
  endsAt: instant,
});
export type DishOffer = z.infer<typeof dishOfferSchema>;

export const dishCardSchema = z.object({
  id: z.uuid(),
  slug: dishSlugSchema,
  title: z.string(),
  cuisine: cuisineSchema,
  priceCents: cents,
  /** The first photo (a path on this site), or null: show the placeholder plate. */
  image: z.string().nullable(),
  /** 0 to 5, one decimal. 0 when there are no reviews yet. */
  ratingAvg: z.number().min(0).max(5),
  ratingCount: z.int().min(0),
  isSpecial: z.boolean(),
  /** False: sold out today. Still listed (after the available dishes) but not orderable. */
  isAvailable: z.boolean(),
  /** The most ordered dish of its cuisine. */
  isBestSeller: z.boolean(),
  offer: dishOfferSchema.nullable(),
  /**
   * F12.5: what shows on the dish (Vegetarian, Vegan, Spicy). Always sent by the server; optional
   * in the type only so older fixtures still compile.
   */
  tags: z.array(z.enum(DishTag)).optional(),
  /**
   * F12.5 (U18): sold out since today's opening, or from before it; null while available. Always
   * sent by the server; optional in the type only so older fixtures still compile.
   */
  soldOutWhen: z.enum(['today', 'earlier']).nullable().optional(),
});
export type DishCard = z.infer<typeof dishCardSchema>;

/** The line customers read under a photo, as parts (lib/photo-credit.ts); never HTML. */
export const creditLineSchema = z.object({
  form: z.enum(['site', 'cc', 'cc-untitled']),
  author: z.object({ text: z.string(), href: z.string().nullable() }),
  site: z.object({ text: z.enum(['Unsplash', 'Pexels']), href: z.string() }).nullable(),
  title: z.object({ text: z.string(), href: z.string().nullable() }).nullable(),
  license: z
    .object({ text: z.enum(['CC0 1.0', 'CC BY 2.0', 'CC BY 4.0']), href: z.string() })
    .nullable(),
  made: z.string().nullable(),
});

/**
 * A dish page's photo: `alt` is '' for a decorative one; no credit for our own photos or seeded
 * ones of unknown source.
 */
export const dishPhotoSchema = z.object({
  url: z.string(),
  alt: z.string(),
  credit: creditLineSchema.nullable(),
});
export type DishPhoto = z.infer<typeof dishPhotoSchema>;

export const dishDetailSchema = dishCardSchema.extend({
  description: z.string(),
  /** Every photo, in order. Empty: show the placeholder plate. */
  images: z.array(z.string()),
  /**
   * F12.5 (S7.2, S7.3): the gallery with its descriptions and credits, in order. Always sent by
   * the server; optional in the type only so older fixtures still compile.
   */
  photos: z.array(dishPhotoSchema).optional(),
  /** The flavors this dish can be adjusted with. */
  flavors: z.array(z.string()),
  prepMinutes: z.int().min(0),
});
export type DishDetail = z.infer<typeof dishDetailSchema>;

export const cuisineCountsSchema = z.record(cuisineSchema, z.int().min(0));
export type CuisineCounts = z.infer<typeof cuisineCountsSchema>;

/** Dishes already in the browser's cart, checked again before adding or showing them. */
export const dishIdsInput = z.object({ ids: z.array(z.uuid()).min(1).max(50) }).strict();
export type DishIdsInput = z.input<typeof dishIdsInput>;

export const dishSuggestionsInput = z
  .object({
    id: z.uuid(),
    cuisine: cuisineSchema,
    limit: z.int().min(1).max(6).default(3),
  })
  .strict();
export type DishSuggestionsInput = z.input<typeof dishSuggestionsInput>;

// ------------------------------------------------------------------ search (F3 S6)

/** Longer queries are cut to this many characters (S6.8). */
export const SEARCH_MAX_LENGTH = 100;

/**
 * What the customer typed. Anything up to 1000 characters is accepted and cut to 100 on the
 * server; control characters are ignored (S6.14). It is only ever used as Postgres full-text
 * and trigram input, never as a pattern.
 */
export const menuSearchInput = z.object({ q: z.string().max(1000) }).strict();
export type MenuSearchInput = z.input<typeof menuSearchInput>;

export const menuSearchResultSchema = z.object({
  /** The query as searched: cleaned, spaces collapsed, at most 100 characters. Render as text. */
  query: z.string(),
  /**
   * all: nothing to search for (empty, only stop words such as "the", or only punctuation):
   * show the whole menu. matches: `ids` hold the matches. suggestions: no exact match, `ids`
   * hold close matches and `didYouMean` the best one (S6.5). none: nothing matches (S6.7).
   */
  kind: z.enum(['all', 'matches', 'suggestions', 'none']),
  /**
   * Dish ids in result order: dishes whose name matches first, sold-out dishes last (S6.2).
   * Price and cuisine filters apply to these in the browser (B10).
   */
  ids: z.array(z.uuid()),
  /** With kind suggestions: the closest dish name, e.g. "Bulgogi". */
  didYouMean: z.string().nullable(),
});
export type MenuSearchResult = z.infer<typeof menuSearchResultSchema>;

// ------------------------------------------------------------------ campaigns

export const campaignCouponSchema = z.object({
  code: z.string(),
  description: z.string().nullable(),
  type: z.enum(CouponType),
  /** PERCENT coupons only. */
  percentOff: z.int().min(1).max(100).nullable(),
  /** FIXED coupons only. */
  amountOffCents: cents.nullable(),
  minSubtotalCents: cents,
  maxDiscountCents: cents.nullable(),
  /** Empty: valid on every cuisine. */
  cuisines: z.array(cuisineSchema),
  endsAt: instant.nullable(),
  /**
   * F12: only a customer's first order may use it. Always sent by the server; optional in the type
   * only so older fixtures still compile.
   */
  firstOrderOnly: z.boolean().optional(),
});
export type CampaignCoupon = z.infer<typeof campaignCouponSchema>;

export const campaignBannerSchema = z.object({
  id: z.uuid(),
  placement: placementSchema,
  title: z.string(),
  subtitle: z.string().nullable(),
  /** The picture's address (`picture.src`), kept until every reader moves to `picture`. */
  image: z.string().nullable(),
  /**
   * F12 (U12): checked and resolved on read; `alt` is '' for a decorative picture. Always sent by
   * the server; optional in the type only so older fixtures still compile.
   */
  picture: z.object({ src: z.string(), alt: z.string() }).nullable().optional(),
  /** Null: no button. The href is always a path on this site. */
  cta: z.object({ label: z.string(), href: z.string() }).nullable(),
  startsAt: instant,
  /** F12 (§4.2): the effective end, the earlier of the campaign's end and its code's. */
  endsAt: instant,
  coupon: campaignCouponSchema.nullable(),
  /** Featured dishes that can be ordered now; sold-out ones are left out. */
  dishes: z.array(dishCardSchema),
});
export type CampaignBanner = z.infer<typeof campaignBannerSchema>;

/**
 * F12 (§8.4): what each storefront page reads for its placements, with the server's clock so
 * countdowns count from it (gap 1). Home shows at most 5; the bar and the top of the menu one.
 */
export interface StorefrontPromotions {
  serverNow: string;
  timeZone: string;
  bar: CampaignBanner | null;
  home: CampaignBanner[];
  menuTop: CampaignBanner | null;
}

// ------------------------------------------------------------------ store

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const weekdaySchema = z.enum(WEEKDAYS);
export type Weekday = z.infer<typeof weekdaySchema>;

export const clockTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

/** Close at or before open means after midnight: 18:00 to 02:00, or 00:00 to 00:00 (all day). */
export const dayHoursSchema = z.object({ open: clockTimeSchema, close: clockTimeSchema });
export type DayHours = z.infer<typeof dayHoursSchema>;

const dayEntry = dayHoursSchema.nullish();

/** SiteSettings.openingHours: one range per weekday in the store's time zone; missing or null is closed. */
export const openingHoursSchema = z.object({
  mon: dayEntry,
  tue: dayEntry,
  wed: dayEntry,
  thu: dayEntry,
  fri: dayEntry,
  sat: dayEntry,
  sun: dayEntry,
});
export type OpeningHours = z.infer<typeof openingHoursSchema>;

/** A moment in the store's day, ready to word: "until 9 pm", "opens 11 am tomorrow". */
export const storeMomentSchema = z.object({
  at: instant,
  weekday: weekdaySchema,
  time: clockTimeSchema,
  /** Relative to the time the status was computed for, in the store's time zone. */
  day: z.enum(['today', 'tomorrow', 'later']),
});
export type StoreMoment = z.infer<typeof storeMomentSchema>;

export const footerLinkGroupSchema = z.object({
  title: z.string(),
  links: z.array(z.object({ label: z.string(), href: z.string() })),
});
export type FooterLinkGroup = z.infer<typeof footerLinkGroupSchema>;

export const storeStatusSchema = z.object({
  /** IANA name, for example America/New_York. Show every time in this zone. */
  timeZone: z.string(),
  /** The instant this status was computed for. */
  at: instant,
  /**
   * F12.5 (§8.6): the latest opening at or before `at`; null with no hours. Always sent by the
   * server; optional in the type only so older fixtures still compile.
   */
  todayOpensAt: instant.nullable().optional(),
  /** The store's weekday at that instant, for marking today's row in the hours. */
  today: weekdaySchema,
  isOpen: z.boolean(),
  /** When open: the end of this opening. Null when open around the clock. */
  closesAt: storeMomentSchema.nullable(),
  /** When closed: the next opening. Null when no hours are set. */
  opensAt: storeMomentSchema.nullable(),
  /**
   * F18: the kitchen paused new orders until `until` (open by its hours, but checkout refuses
   * with STORE_PAUSED). `paused` is whether that holds at `at`; it ends by itself.
   */
  pause: z.object({ until: instant, untilClosing: z.boolean() }).nullable().optional(),
  paused: z.boolean().optional(),
  /** Monday first. Null hours: closed that day. */
  weeklyHours: z.array(z.object({ weekday: weekdaySchema, hours: dayHoursSchema.nullable() })),
  store: z.object({
    name: z.string(),
    addressText: z.string(),
    phone: z.string(),
    email: z.string(),
  }),
  /** Footer link groups. Every href is a path on this site or an https URL. */
  footerLinks: z.array(footerLinkGroupSchema),
  /** F15: Contact and footer's published words; blank means the built-in words. */
  texts: z
    .object({ contactLine: z.string(), hoursNote: z.string().nullable(), footerLine: z.string() })
    .optional(),
  delivery: z.object({
    /** The promise shown everywhere: "delivered within 45 minutes". */
    promiseMinutes: z.int().min(1),
    radiusKm: z.number().min(0),
    /** The fee is baseFeeCents + perKmFeeCents per km; "Delivery from" uses baseFeeCents. */
    baseFeeCents: cents,
    perKmFeeCents: cents,
  }),
});
export type StoreStatus = z.infer<typeof storeStatusSchema>;
