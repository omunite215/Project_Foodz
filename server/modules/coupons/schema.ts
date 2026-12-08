import { z } from 'zod';
import { normalizeCode } from '@/server/modules/cart/schema';
import type { CouponType, Cuisine } from '@/server/db/enums';
import { cuisineSchema } from '@/server/modules/menu/schema';
import { requiredLine } from '@/server/modules/promotions/text-input';
import { stepUpInput } from '@/server/modules/staff/schema';
import { searchTerm } from '@/server/modules/users/schema';

/*
 * F12 coupon admin: the contract as code (docs/features/F12/contract.md §9–§12). Store credit and
 * personal codes are never written here and never listed outside the read-only credit tab.
 */

export const COUPON_TABS = ['on', 'scheduled', 'off', 'ended', 'credit'] as const;
export type CouponTab = (typeof COUPON_TABS)[number];

export const COUPON_STATUSES = ['on', 'scheduled', 'off', 'ended', 'used-up'] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];

export const COUPON_LIMITS = {
  description: 120,
  percentMax: 100,
  centsMin: 50,
  amountMax: 10_000,
  maxDiscountMax: 50_000,
  minSubtotalMax: 50_000,
  usageMax: 1_000_000,
  perUserMax: 1_000,
  pageSize: 50,
  /** A112.3: under this many characters a generous code without limits is easy to guess. */
  guessableUnder: 8,
} as const;

export const COUPON_FIELD_ERRORS = {
  codeFormat: 'Codes are 4 to 32 letters, digits and hyphens, starting with a letter or digit.',
  descriptionMissing: 'Write what customers read.',
  descriptionLong: 'Keep it to 120 characters.',
  percent: 'Enter a whole number from 1 to 100.',
  upTo: 'Set an "Up to" amount for 50% or more.',
  amount: 'Enter an amount from $0.50 to $100.00.',
  maxDiscount: 'Enter an amount from $0.50 to $500.00.',
  minimum: 'Enter an amount from $0 to $500.',
  limit: 'Enter 1 or more, or leave it empty.',
  perUserOverTotal: "Uses per customer can't be more than uses in total.",
  firstOrderPerUser: 'Set to 1 by First order only.',
  cuisines: 'Each cuisine can be chosen once.',
} as const;

/** "kbbq 5" and " KBBQ5 " are KBBQ5 (F3's normalisation); 4 to 32 characters for a new code. */
export const couponCodeInput = z
  .string()
  .max(64)
  .transform(normalizeCode)
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9-]{3,31}$/, COUPON_FIELD_ERRORS.codeFormat));

const isoDate = z.iso.date();
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const fold = z.enum(['first', 'second']);

export const couponDiscountInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('percent'),
      percent: z
        .int(COUPON_FIELD_ERRORS.percent)
        .min(1, COUPON_FIELD_ERRORS.percent)
        .max(100, COUPON_FIELD_ERRORS.percent),
      maxCents: z
        .int(COUPON_FIELD_ERRORS.maxDiscount)
        .min(COUPON_LIMITS.centsMin, COUPON_FIELD_ERRORS.maxDiscount)
        .max(COUPON_LIMITS.maxDiscountMax, COUPON_FIELD_ERRORS.maxDiscount)
        .nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('amount'),
      cents: z
        .int(COUPON_FIELD_ERRORS.amount)
        .min(COUPON_LIMITS.centsMin, COUPON_FIELD_ERRORS.amount)
        .max(COUPON_LIMITS.amountMax, COUPON_FIELD_ERRORS.amount),
    })
    .strict(),
  z.object({ kind: z.literal('freeDelivery') }).strict(),
]);
export type CouponDiscountInput = z.infer<typeof couponDiscountInput>;

export const couponTermsInput = z
  .object({
    code: z.object({ value: couponCodeInput, generated: z.boolean() }).strict(),
    description: requiredLine(
      COUPON_LIMITS.description,
      COUPON_FIELD_ERRORS.descriptionLong,
      COUPON_FIELD_ERRORS.descriptionMissing,
    ),
    discount: couponDiscountInput,
    cuisines: z
      .array(cuisineSchema)
      .max(3)
      .refine((list) => new Set(list).size === list.length, COUPON_FIELD_ERRORS.cuisines),
    minSubtotalCents: z
      .int(COUPON_FIELD_ERRORS.minimum)
      .min(0, COUPON_FIELD_ERRORS.minimum)
      .max(COUPON_LIMITS.minSubtotalMax, COUPON_FIELD_ERRORS.minimum),
    who: z.enum(['everyone', 'firstOrder']),
    usageLimit: z
      .int(COUPON_FIELD_ERRORS.limit)
      .min(1, COUPON_FIELD_ERRORS.limit)
      .max(COUPON_LIMITS.usageMax)
      .nullable(),
    perUserLimit: z
      .int(COUPON_FIELD_ERRORS.limit)
      .min(1, COUPON_FIELD_ERRORS.limit)
      .max(COUPON_LIMITS.perUserMax)
      .nullable(),
    starts: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('now') }).strict(),
      z
        .object({ kind: z.literal('at'), date: isoDate, time: clockTime, fold: fold.optional() })
        .strict(),
      z.object({ kind: z.literal('keep') }).strict(),
    ]),
    ends: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('none') }).strict(),
      z
        .object({ kind: z.literal('at'), date: isoDate, time: clockTime, fold: fold.optional() })
        .strict(),
    ]),
  })
  .strict()
  .superRefine((terms, ctx) => {
    if (
      terms.discount.kind === 'percent' &&
      terms.discount.percent >= 50 &&
      terms.discount.maxCents === null
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['discount', 'maxCents'],
        message: COUPON_FIELD_ERRORS.upTo,
      });
    }
    if (terms.who === 'firstOrder' && terms.perUserLimit !== null && terms.perUserLimit !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['perUserLimit'],
        message: COUPON_FIELD_ERRORS.firstOrderPerUser,
      });
    }
    if (
      terms.usageLimit !== null &&
      terms.perUserLimit !== null &&
      terms.perUserLimit > terms.usageLimit
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['perUserLimit'],
        message: COUPON_FIELD_ERRORS.perUserOverTotal,
      });
    }
  });
export type CouponTermsInput = z.infer<typeof couponTermsInput>;

export const createCouponInput = z
  .object({
    idempotencyKey: z.uuid(),
    terms: couponTermsInput,
    on: z.boolean().default(true),
    stepUp: stepUpInput.optional(),
  })
  .strict();
export const updateCouponInput = z
  .object({
    couponId: z.uuid(),
    expectedVersion: z.int().min(1),
    idempotencyKey: z.uuid(),
    terms: couponTermsInput,
    stepUp: stepUpInput.optional(),
  })
  .strict();
export const switchCouponInput = z
  .object({
    couponId: z.uuid(),
    expectedVersion: z.int().min(1),
    idempotencyKey: z.uuid(),
    on: z.boolean(),
    stepUp: stepUpInput.optional(),
  })
  .strict();
export const undoCouponSwitchInput = z.object({ eventId: z.uuid() }).strict();
export const deleteCouponInput = z
  .object({ couponId: z.uuid(), expectedVersion: z.int().min(1) })
  .strict();
export const couponIdInput = z.object({ couponId: z.uuid() }).strict();
/** Rows a list holds, read again by id whatever their tab (design 1.10): 50 at most. */
export const couponRowsInput = z.object({ ids: z.array(z.uuid()).min(1).max(50) }).strict();
export const couponHistoryInput = z
  .object({ couponId: z.uuid(), cursor: z.string().max(200).optional() })
  .strict();

export const couponsQueryInput = z
  .object({
    tab: z.enum(COUPON_TABS).default('on').catch('on'),
    q: z.string().default('').catch('').transform(searchTerm),
    type: z
      .array(z.enum(['percent', 'amount', 'freeDelivery']))
      .max(3)
      .default([])
      .catch([]),
    cuisine: z
      .array(z.enum(['every', 'KOREAN', 'THAI', 'VIETNAMESE']))
      .max(4)
      .default([])
      .catch([]),
    first: z.boolean().default(false).catch(false),
    campaign: z.boolean().default(false).catch(false),
    sort: z.enum(['created', 'uses', 'end']).default('created').catch('created'),
    page: z.int().min(1).max(1000).default(1).catch(1),
  })
  .strict();
export type CouponsQuery = z.infer<typeof couponsQueryInput>;

export const USE_STATUS_FILTERS = ['all', 'used', 'on-hold', 'given-back'] as const;
export const couponUsesInput = z
  .object({
    couponId: z.uuid(),
    status: z.enum(USE_STATUS_FILTERS).optional().catch(undefined),
    from: isoDate.optional().catch(undefined),
    to: isoDate.optional().catch(undefined),
    first: z.boolean().optional().catch(undefined),
    q: z
      .string()
      .optional()
      .catch(undefined)
      .transform((value) => (value ? searchTerm(value) : '')),
    page: z.int().min(1).max(1000).default(1).catch(1),
  })
  .strict();
export type CouponUsesQuery = z.infer<typeof couponUsesInput>;

export const storeCreditListInput = z
  .object({
    q: z
      .string()
      .optional()
      .catch(undefined)
      .transform((value) => (value ? searchTerm(value) : '')),
    page: z.int().min(1).max(1000).default(1).catch(1),
  })
  .strict();

/**
 * The builder's unsaved terms for the preview: loose, never refused for content. A saved coupon's
 * id lets a kept start ("keep") read its own start.
 */
export const previewCustomerWordsInput = z
  .object({ couponId: z.uuid().optional(), terms: z.unknown() })
  .strict();
export const previewCouponChangeInput = z
  .object({
    couponId: z.uuid().optional(),
    terms: z.unknown(),
    expectedVersion: z.int().min(1).optional(),
  })
  .strict();
export const previewSwitchOffInput = z.object({ couponId: z.uuid() }).strict();

// ------------------------------------------------------------------ DTOs (§10–§11)

/** §11.1's input shape with the dates as the store's wall clock, for the form and Duplicate. */
export interface CouponTermsForm {
  code: string;
  description: string | null;
  discount: CouponDiscountInput;
  cuisines: Cuisine[];
  minSubtotalCents: number;
  who: 'everyone' | 'firstOrder';
  usageLimit: number | null;
  perUserLimit: number | null;
  starts: { date: string; time: string; fold: 'first' | 'second' | null; abbr: string; at: string };
  ends: {
    date: string;
    time: string;
    fold: 'first' | 'second' | null;
    abbr: string;
    at: string;
  } | null;
}

export interface CouponCampaignRef {
  id: string;
  title: string;
  placementWords: string;
  statusWords: string;
}

export interface CouponActions {
  switchOff: boolean;
  switchOn: boolean;
  duplicate: boolean;
  delete: boolean;
  readOnly: boolean;
}

export interface CouponRow {
  id: string;
  code: string;
  description: string | null;
  givesWords: string;
  minimumWords: string;
  whoWords: string;
  firstOrderOnly: boolean;
  usedCount: number;
  onHold: number;
  usageLimit: number | null;
  usesWords: string;
  usesSpoken: string;
  status: CouponStatus;
  statusWords: string;
  statusSpoken: string;
  startsAt: string;
  endsAt: string | null;
  campaigns: CouponCampaignRef[];
  version: number;
  actions: CouponActions;
  undo: { eventId: string; until: string } | null;
}

export interface CouponsPage {
  serverNow: string;
  query: CouponsQuery;
  rows: CouponRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: 50;
  counts: Record<CouponTab, number>;
  captionWords: string;
  countWords: string;
  credit: StoreCreditPage | null;
}

export interface CouponView {
  serverNow: string;
  id: string;
  code: string;
  description: string | null;
  terms: CouponTermsForm;
  status: CouponStatus;
  statusWords: string;
  firstOrderOnly: boolean;
  headerWords: string;
  usedCount: number;
  onHold: number;
  redemptions: number;
  locked: { code: boolean; type: boolean; words: string | null };
  minUsageLimit: number;
  lastChangeWords: string;
  timeZone: string;
  campaigns: CouponCampaignRef[];
  version: number;
  stepUpFreshUntil: string | null;
  endedWords: string | null;
  actions: CouponActions & { save: boolean };
  readOnlyWords: string | null;
  undo: { eventId: string; until: string } | null;
}

export type UseStatus =
  | 'used'
  | 'on-hold'
  | 'given-back-cancelled'
  | 'given-back-unpaid'
  | 'given-back-failed';

export interface CouponUseRow {
  redemptionId: string;
  orderId: string;
  orderNumber: string;
  placedAt: string;
  placedWords: string;
  customer: {
    userId: string | null;
    name: string;
    masked: boolean;
    banned: boolean;
    flags: { kind: 'shared-phone' | 'shared-card'; words: string }[] | null;
  };
  firstOrder: boolean;
  gaveCents: number;
  gaveWords: string;
  orderTotalCents: number;
  status: UseStatus;
  statusWords: string;
}

export interface CouponUsesPage {
  serverNow: string;
  rows: CouponUseRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: 50;
  captionWords: string;
  countWords: string;
  emptyWords: string | null;
  /** For the demo admin: only sample and demo customers' uses are listed. */
  demoWords: string | null;
}

export interface CouponFigures {
  usedCount: number;
  onHold: number;
  givenBack: number;
  gaveAwayCents: number;
  ordersTotalCents: number;
  averageCents: number | null;
  customers: number;
  firstOrders: number;
  counted: number;
  countedDirectly: number;
  keptByLatePayment: number;
  tiles: { label: string; valueWords: string; subWords: string | null }[];
  countedWords: string | null;
  refundsWords: string;
  /** For the demo admin: the figures count only sample and demo customers' uses. */
  demoWords: string | null;
}

export interface CouponHistoryEntry {
  id: string;
  at: string;
  dayWords: string;
  timeWords: string;
  kind: 'created' | 'updated' | 'switched-off' | 'switched-on' | 'undone' | 'used-up';
  lines: string[];
  details: string[];
  codeChecked: boolean;
}

export interface CouponHistoryPage {
  entries: CouponHistoryEntry[];
  nextCursor: string | null;
}

export interface StoreCreditRow {
  couponId: string;
  customer: { userId: string | null; name: string; masked: boolean };
  cents: number;
  status: 'available' | 'on-hold' | 'used' | 'expired' | 'removed';
  statusWords: string;
  source: {
    orderId: string | null;
    orderNumber: string | null;
    caseId: string | null;
    caseNumber: number | null;
  };
  parentWords: string | null;
  expiresAt: string | null;
  expiresWords: string | null;
  last4Words: string;
  last4Spoken: string;
  caseLink: { caseId: string; words: string } | null;
}

export interface StoreCreditPage {
  summaryWords: string;
  demoWords: string | null;
  rows: StoreCreditRow[];
  total: number;
  page: number;
  pageCount: number;
}

export interface PickableCoupon {
  id: string;
  code: string;
  optionWords: string;
  whatWords: string;
  whoWords: string;
  datesWords: string;
  status: 'on' | 'scheduled';
  statusWords: string;
  startsAt: string;
  endsAt: string | null;
}

export interface CustomerWordsPreview {
  serverNow: string;
  offerWords: { code: string; description: string | null; endsWords: string | null } | null;
  cartLineWords: string | null;
  freeDeliveryWords: string | null;
  exampleWords: string | null;
  refusals: string[];
  warnings: string[];
}

export interface CouponChangePreview {
  changes: { label: string; from: string; to: string }[];
  givesMoreAway: boolean;
  stepUpRequired: boolean;
  effects: string[];
  campaignsNaming: { id: string; title: string; words: string }[];
}

export interface CouponWriteResult {
  coupon: CouponView;
  noticeWords: string;
  campaignAlert: { campaignId: string; words: string } | null;
  codeNote: string | null;
  replayed: boolean;
}

export interface CouponSwitchResult {
  coupon: CouponView;
  noticeWords: string;
  /**
   * The Undo's deadline, and the database's clock when it answered, read in the same statement:
   * the time left is `until − at`, counted on the screen from when the action was sent, so the
   * screen never mixes the database's clock with this server's `serverNow` (design 3.1).
   */
  undo: { eventId: string; until: string; at: string } | null;
  replayed: boolean;
}

export interface CouponDeleteResult {
  noticeWords: string;
}

/** What a refusal carries besides its words. */
export interface CouponRefusalDetails {
  words?: string;
  closeOnly?: boolean;
  uses?: number;
  retryAt?: string;
  problems?: { field: string; code: string; words: string }[];
  latest?: { version: number; changes: { label: string; from: string; to: string }[] };
}

export type { CouponType };
