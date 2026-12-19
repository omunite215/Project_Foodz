import { z } from 'zod';
import type { ComparisonKind } from '@/lib/analytics/compare';
import {
  FILE_IDS,
  type IsoDate,
  type ResolvedRange,
  type SectionId,
} from '@/lib/analytics/sections';
import type { FigureKind, WasState } from '@/lib/analytics/text';

/*
 * The overview's contract (F16 brief §5, contract §4, trimmed): strict inputs, and the payload
 * each section answers. Live aggregates, so there is no run, revision or freshness here.
 */

const storeDate = z.iso.date();

export const rangeInput = z
  .object({
    from: storeDate,
    to: storeDate,
    compare: z.enum(['previous', 'none']).catch('previous'),
  })
  .strict();
export type RangeInput = z.input<typeof rangeInput>;
export type RangeQuery = z.output<typeof rangeInput>;

export const DISH_SORTS = ['sold', 'sales'] as const;
export const DISH_CUISINES = ['all', 'korean', 'thai', 'vietnamese'] as const;

export const dishesInput = rangeInput
  .extend({
    sort: z.enum(DISH_SORTS).catch('sold'),
    cuisine: z.enum(DISH_CUISINES).catch('all'),
  })
  .strict();
export type DishesInput = z.input<typeof dishesInput>;
export type DishesQuery = z.output<typeof dishesInput>;

export const exportBody = z
  .object({ file: z.enum(FILE_IDS), from: storeDate, to: storeDate })
  .strict();
export type ExportBody = z.input<typeof exportBody>;

// ------------------------------------------------------------------ a figure and a series

/** A figure with its earlier value, or CONTENT_EDITOR's "Fewer than 5" with no number at all. */
export type Figure =
  | { value: number | null; kind: FigureKind; was: number | null; wasState: WasState }
  | { suppressed: true };

export interface Point {
  from: IsoDate;
  to: IsoDate;
  days: number;
  /** Null: nothing to draw (a median over fewer than 5 deliveries). */
  value: number | null;
  /** The earlier period's point at the same position (A217.6). */
  was: number | null;
}

export interface Series {
  id: string;
  kind: FigureKind;
  points: Point[];
}

export interface Comparison {
  from: IsoDate | null;
  to: IsoDate | null;
  kind: ComparisonKind | null;
  state: 'ok' | 'before-figures' | 'off';
}

interface Envelope {
  range: ResolvedRange;
  comparison: Comparison;
  /** No orders (or codes, campaigns, couriers) in the range (A230.2, A230.5). */
  empty: boolean;
  asOf: string;
}

// ------------------------------------------------------------------ the sections

export interface SalesSection extends Envelope {
  section: 'sales';
  figures: {
    sales: Figure;
    paid: Figure;
    kept: Figure;
    average: Figure;
    food: Figure;
    codeDiscounts: Figure;
    deliveryCharged: Figure;
    tax: Figure;
    tips: Figure;
    givenBack: Figure;
  };
  /** 'sales' and 'kept'. */
  series: Series[];
}

export interface OrdersSection extends Envelope {
  section: 'orders';
  figures: {
    orders: Figure;
    cardOrders: Figure;
    cashOrders: Figure;
    customers: Figure;
    firstOrders: Figure;
    returning: Figure;
    /** read-sales only: SUPPORT never gets the key (A219.3). */
    average?: Figure;
  };
  /** 'cardOrders' and 'cashOrders', stacked. */
  series: Series[];
}

export interface PaymentsSection extends Envelope {
  section: 'payments';
  figures: {
    card: Figure;
    cash: Figure;
    creditSpent: Figure;
    cardOrders: Figure;
    cashOrders: Figure;
    creditSpentOrders: Figure;
    cardShareOfOrders: Figure;
    cardShareOfMoney: Figure;
    cardRefunds: Figure;
    creditGiven: Figure;
    paid: Figure;
  };
}

export interface RefundsSection extends Envelope {
  section: 'refunds';
  figures: {
    givenBack: Figure;
    givenBackOrders: Figure;
    givenBackShareOfOrders: Figure;
    cardRefunds: Figure;
    cardRefundOrders: Figure;
    creditGiven: Figure;
    creditGivenOrders: Figure;
    lostDisputes: Figure;
    cancelled: Figure;
    cancelRate: Figure;
    cancelledWorth: Figure;
    unfinished: Figure;
  };
  byCancelReason: { reason: string; orders: number }[];
  /** 'givenBack'. */
  series: Series[];
  pendingRefunds: { count: number; cents: number } | null;
}

export interface CodeRow {
  coupon: { id: string; code: string; firstOrderOnly: boolean };
  uses: Figure;
  gaveAway: Figure;
  firstOrders: Figure;
  paid: Figure;
  averagePaid: Figure;
  givenBack: Figure;
  netPaid: Figure;
  onTheWay: { count: number; cents: number } | null;
}

export interface CodesSection extends Envelope {
  section: 'codes';
  figures: {
    gaveAway: Figure;
    uses: Figure;
    ordersShare: Figure;
    /** read-sales only. */
    fullPrice?: Figure;
    shareOfFullPrice?: Figure;
  };
  rows: CodeRow[];
}

export interface CampaignRow {
  campaign: { id: string; title: string; placement: string };
  liveDays: { first: IsoDate; last: IsoDate; days: number; ofRange: number };
  includesToday: boolean;
  code: {
    coupon: { id: string; code: string };
    uses: Figure;
    gaveAway: Figure;
    firstOrders: Figure;
    /** read-sales only. */
    paid?: Figure;
  } | null;
  featured: { dishes: number; quantity: Figure; perDay: number | null } | null;
}

export interface CampaignsSection extends Envelope {
  section: 'campaigns';
  rows: CampaignRow[];
}

export type Cuisine = 'KOREAN' | 'THAI' | 'VIETNAMESE';

export interface DishRow {
  rank: number;
  dish: { id: string; name: string; cuisine: Cuisine };
  sold: Figure;
  /** read-sales only. */
  itemSales?: Figure;
  shareOfFood?: Figure;
}

export interface DishesSection extends Envelope {
  section: 'dishes';
  sort: (typeof DISH_SORTS)[number];
  cuisine: (typeof DISH_CUISINES)[number];
  /** Every dish sold in the range, sorted; the page shows ten and "Show all". */
  rows: DishRow[];
  /** Every dish after the tenth, together. */
  others: { dishes: number; sold: Figure; itemSales?: Figure } | null;
  /** read-service only: CONTENT_EDITOR gets no totals, so no sum gives a small count away. */
  totals?: { sold: Figure; itemSales?: Figure };
}

export interface DeliverySection extends Envelope {
  section: 'delivery';
  figures: {
    delivered: Figure;
    doorMedian: Figure;
    doorP90: Figure;
    onTime: Figure;
    onTimeCount: Figure;
    late: Figure;
    refused: Figure;
  };
  /** Fewer than 5 deliveries: the minutes themselves, no median (A225.6). */
  tooFew: { minutes: number[] } | null;
  /** 'doorMedian' and 'doorP90'. */
  series: Series[];
}

export interface CourierRow {
  courier: { id: string; name: string };
  online: number;
  deliveries: number;
  deliveriesPerHour: number | null;
  roadAverage: number | null;
  earned: number;
}

export interface CouriersSection extends Envelope {
  section: 'couriers';
  figures: {
    couriers: Figure;
    online: Figure;
    deliveries: Figure;
    deliveriesPerHour: Figure;
    earned: Figure;
  };
  /** 'deliveries'. */
  series: Series[];
  /** Most online first. */
  rows: CourierRow[];
}

export type SectionDto =
  | SalesSection
  | OrdersSection
  | PaymentsSection
  | RefundsSection
  | CodesSection
  | CampaignsSection
  | DishesSection
  | DeliverySection
  | CouriersSection;

export type SectionOf<S extends SectionId> = Extract<SectionDto, { section: S }>;

// ------------------------------------------------------------------ today so far

export interface TodaySoFar {
  day: IsoDate;
  asOf: string;
  orders: number;
  cardOrders: number;
  cashOrders: number;
  /** read-sales only. */
  sales?: number;
  average?: number | null;
  refunds: { cents: number; orders: number };
  onTheWay: { count: number; cents?: number };
  cancelled: number;
  unfinished: number;
  delivery: { tooFew: true; minutes: number[] } | { tooFew: false; median: number } | null;
  refused: number;
  /** The same weekday a week earlier, up to the same time of day (A217.1). */
  compare: { day: IsoDate; until: string; orders: number; sales?: number };
}
