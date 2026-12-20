import { can, type Role } from '@/server/auth/roles';
import {
  type IsoDate,
  pointIndexOf,
  type PointBounds,
  type ResolvedRange,
  TOO_FEW_DELIVERIES,
} from '@/lib/analytics/sections';
import type { FigureKind, WasState } from '@/lib/analytics/text';
import type {
  CampaignRow,
  CampaignsSection,
  CodeRow,
  CodesSection,
  Comparison,
  CourierRow,
  CouriersSection,
  Cuisine,
  DeliverySection,
  DishesQuery,
  DishesSection,
  DishRow,
  Figure,
  OrdersSection,
  PaymentsSection,
  RefundsSection,
  SalesSection,
  Series,
  TodaySoFar,
} from './schema';
import { SUPPRESSED, shown, suppressSet, tooFewOrders } from './suppress';

/*
 * Figures into payloads, per role (F16 contract §1.4, §5.2). Pure, so every section is built
 * and checked in unit tests from one set of figures. Three switches, each from one permission:
 * `money` (read-sales) keeps the money keys, which are otherwise absent, not null or 0;
 * `exact` (read-service) keeps counts under 5; `couriers` (read-couriers) opens Couriers.
 */

export interface Shape {
  money: boolean;
  exact: boolean;
  couriers: boolean;
  demo: boolean;
}

export const shapeOf = (role: Role, isDemo: boolean): Shape => ({
  money: can(role, { analytics: ['read-sales'] }),
  exact: can(role, { analytics: ['read-service'] }),
  couriers: can(role, { analytics: ['read-couriers'] }),
  demo: isDemo,
});

// ------------------------------------------------------------------ maths

/** n ÷ d rounded half up, for non-negative integers, with integer maths. */
export function roundHalfUp(n: number, d: number): number {
  if (d <= 0) throw new RangeError('divisor must be positive');
  return n >= 0 ? Math.floor((2 * n + d) / (2 * d)) : -Math.floor((-2 * n + d) / (2 * d));
}

/** The nearest-rank percentile: rank ⌈p × n⌉ of the sorted values (contract §1.6). */
export function nearestRank(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.max(1, Math.ceil(p * sorted.length));
  return sorted[rank - 1] ?? null;
}

const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null);

// ------------------------------------------------------------------ one day's order figures

export interface DayFacts {
  day: IsoDate;
  orders: number;
  cardOrders: number;
  cashOrders: number;
  firstOrders: number;
  food: number;
  codeDiscounts: number;
  deliveryFees: number;
  deliveryCharged: number;
  tax: number;
  tips: number;
  card: number;
  cash: number;
  creditSpent: number;
  creditSpentOrders: number;
  cardRefunds: number;
  cardRefundOrders: number;
  creditGiven: number;
  creditGivenOrders: number;
  lostDisputes: number;
  givenBack: number;
  givenBackOrders: number;
  cancelled: number;
  cancelledWorth: number;
  unfinished: number;
  delivered: number;
  onTime: number;
  late: number;
  refused: number;
  onTheWay: number;
  onTheWayCents: number;
  pendingRefunds: number;
  pendingRefundCents: number;
}

export type Totals = Omit<DayFacts, 'day'>;

export const ZERO: Totals = {
  orders: 0,
  cardOrders: 0,
  cashOrders: 0,
  firstOrders: 0,
  food: 0,
  codeDiscounts: 0,
  deliveryFees: 0,
  deliveryCharged: 0,
  tax: 0,
  tips: 0,
  card: 0,
  cash: 0,
  creditSpent: 0,
  creditSpentOrders: 0,
  cardRefunds: 0,
  cardRefundOrders: 0,
  creditGiven: 0,
  creditGivenOrders: 0,
  lostDisputes: 0,
  givenBack: 0,
  givenBackOrders: 0,
  cancelled: 0,
  cancelledWorth: 0,
  unfinished: 0,
  delivered: 0,
  onTime: 0,
  late: 0,
  refused: 0,
  onTheWay: 0,
  onTheWayCents: 0,
  pendingRefunds: 0,
  pendingRefundCents: 0,
};

const TOTAL_KEYS = Object.keys(ZERO).filter((key): key is keyof Totals => key in ZERO);

export function sumDays(days: readonly Totals[]): Totals {
  const total: Totals = { ...ZERO };
  for (const day of days) {
    for (const key of TOTAL_KEYS) total[key] += day[key];
  }
  return total;
}

/**
 * The money ladder (contract §1.4): sales = food − code discounts + delivery charged; paid by
 * customers = sales + tax + tips (which is Σ total + store credit spent); kept in all = paid −
 * everything given back; average = sales ÷ orders, half up, and no average with no orders.
 */
export function ladderOf(t: Totals) {
  const sales = t.food - t.codeDiscounts + t.deliveryCharged;
  const paid = sales + t.tax + t.tips;
  return {
    sales,
    paid,
    kept: paid - t.givenBack,
    average: t.orders > 0 ? roundHalfUp(sales, t.orders) : null,
  };
}

// ------------------------------------------------------------------ figures and series

export interface Frame {
  range: ResolvedRange;
  comparison: Comparison;
  points: PointBounds[];
  comparePoints: PointBounds[];
  asOf: string;
  shape: Shape;
}

/** How the earlier period stands for this section (A217.4): off, before figures, no orders. */
export function wasStateOf(frame: Frame, earlierHasAny: boolean): WasState {
  if (frame.comparison.state === 'off') return 'off';
  if (frame.comparison.state === 'before-figures') return 'before-figures';
  return earlierHasAny ? 'ok' : 'no-orders';
}

export function figure(
  value: number | null,
  was: number | null,
  kind: FigureKind,
  wasState: WasState,
): Figure {
  return { value, kind, was: wasState === 'ok' ? was : null, wasState };
}

/** One series from per-day values, summed into points, with the earlier period by position. */
function seriesOf<T extends { day: IsoDate }>(
  frame: Frame,
  id: string,
  kind: FigureKind,
  days: readonly T[],
  earlier: readonly T[],
  valueOf: (rows: T[]) => number | null,
): Series {
  const bucket = (points: PointBounds[], rows: readonly T[]) => {
    const groups = points.map((): T[] => []);
    for (const row of rows) groups[pointIndexOf(points, row.day)]?.push(row);
    return groups;
  };
  const current = bucket(frame.points, days);
  const before = frame.comparison.state === 'ok' ? bucket(frame.comparePoints, earlier) : [];
  return {
    id,
    kind,
    points: frame.points.map((point, index) => {
      const was = before[index];
      return {
        ...point,
        value: valueOf(current[index] ?? []),
        was: was ? valueOf(was) : null,
      };
    }),
  };
}

const summed =
  (key: keyof Totals) =>
  (rows: readonly Totals[]): number =>
    rows.reduce((total, row) => total + row[key], 0);

interface OrderFigures {
  days: DayFacts[];
  earlier: DayFacts[];
}

const totalsOf = ({ days, earlier }: OrderFigures) => ({
  now: sumDays(days),
  before: sumDays(earlier),
});

// ------------------------------------------------------------------ Sales (A218)

export function salesSection(frame: Frame, input: OrderFigures): SalesSection {
  const { now, before } = totalsOf(input);
  const ladder = ladderOf(now);
  const was = ladderOf(before);
  const state = wasStateOf(frame, before.orders > 0);
  const money = (value: number | null, earlier: number | null) =>
    figure(value, earlier, 'money', state);
  const salesOfDays = (rows: DayFacts[]) => ladderOf(sumDays(rows)).sales;
  const keptOfDays = (rows: DayFacts[]) => ladderOf(sumDays(rows)).kept;
  return {
    section: 'sales',
    ...envelopeOf(frame, now.orders === 0),
    figures: {
      sales: money(ladder.sales, was.sales),
      paid: money(ladder.paid, was.paid),
      kept: money(ladder.kept, was.kept),
      average: money(ladder.average, was.average),
      food: money(now.food, before.food),
      codeDiscounts: money(now.codeDiscounts, before.codeDiscounts),
      deliveryCharged: money(now.deliveryCharged, before.deliveryCharged),
      tax: money(now.tax, before.tax),
      tips: money(now.tips, before.tips),
      givenBack: money(now.givenBack, before.givenBack),
    },
    series: [
      seriesOf(frame, 'sales', 'money', input.days, input.earlier, salesOfDays),
      seriesOf(frame, 'kept', 'money', input.days, input.earlier, keptOfDays),
    ],
  };
}

// ------------------------------------------------------------------ Orders and customers (A219)

export interface CustomerCounts {
  customers: number;
  returning: number;
}

export function ordersSection(
  frame: Frame,
  input: OrderFigures & { customers: CustomerCounts; earlierCustomers: CustomerCounts },
): OrdersSection {
  const { now, before } = totalsOf(input);
  const state = wasStateOf(frame, before.orders > 0);
  const count = (value: number, earlier: number) => figure(value, earlier, 'count', state);
  return {
    section: 'orders',
    ...envelopeOf(frame, now.orders === 0),
    figures: {
      orders: count(now.orders, before.orders),
      cardOrders: count(now.cardOrders, before.cardOrders),
      cashOrders: count(now.cashOrders, before.cashOrders),
      customers: count(input.customers.customers, input.earlierCustomers.customers),
      firstOrders: count(now.firstOrders, before.firstOrders),
      returning: count(input.customers.returning, input.earlierCustomers.returning),
      ...(frame.shape.money && {
        average: figure(ladderOf(now).average, ladderOf(before).average, 'money', state),
      }),
    },
    series: [
      seriesOf(frame, 'cardOrders', 'count', input.days, input.earlier, summed('cardOrders')),
      seriesOf(frame, 'cashOrders', 'count', input.days, input.earlier, summed('cashOrders')),
    ],
  };
}

// ------------------------------------------------------------------ Payments (A220)

export function paymentsSection(frame: Frame, input: OrderFigures): PaymentsSection {
  const { now, before } = totalsOf(input);
  const state = wasStateOf(frame, before.orders > 0);
  const f = (key: keyof Totals, kind: FigureKind) => figure(now[key], before[key], kind, state);
  return {
    section: 'payments',
    ...envelopeOf(frame, now.orders === 0),
    figures: {
      card: f('card', 'money'),
      cash: f('cash', 'money'),
      creditSpent: f('creditSpent', 'money'),
      cardOrders: f('cardOrders', 'count'),
      cashOrders: f('cashOrders', 'count'),
      creditSpentOrders: f('creditSpentOrders', 'count'),
      cardShareOfOrders: figure(
        ratio(now.cardOrders, now.orders),
        ratio(before.cardOrders, before.orders),
        'share',
        state,
      ),
      cardShareOfMoney: figure(
        ratio(now.card, now.card + now.cash),
        ratio(before.card, before.card + before.cash),
        'share',
        state,
      ),
      cardRefunds: f('cardRefunds', 'money'),
      creditGiven: f('creditGiven', 'money'),
      paid: figure(ladderOf(now).paid, ladderOf(before).paid, 'money', state),
    },
  };
}

// ------------------------------------------------------------------ Refunds and cancellations (A221)

export function refundsSection(
  frame: Frame,
  input: OrderFigures & { cancelReasons: { reason: string; orders: number }[] },
): RefundsSection {
  const { now, before } = totalsOf(input);
  const state = wasStateOf(frame, before.orders + before.cancelled > 0);
  const f = (key: keyof Totals, kind: FigureKind) => figure(now[key], before[key], kind, state);
  return {
    section: 'refunds',
    ...envelopeOf(frame, now.orders + now.cancelled + now.unfinished === 0),
    figures: {
      givenBack: f('givenBack', 'money'),
      givenBackOrders: f('givenBackOrders', 'count'),
      givenBackShareOfOrders: figure(
        ratio(now.givenBackOrders, now.orders),
        ratio(before.givenBackOrders, before.orders),
        'share',
        state,
      ),
      cardRefunds: f('cardRefunds', 'money'),
      cardRefundOrders: f('cardRefundOrders', 'count'),
      creditGiven: f('creditGiven', 'money'),
      creditGivenOrders: f('creditGivenOrders', 'count'),
      lostDisputes: f('lostDisputes', 'money'),
      cancelled: f('cancelled', 'count'),
      // A221.5: cancelled ÷ (counted + cancelled).
      cancelRate: figure(
        ratio(now.cancelled, now.orders + now.cancelled),
        ratio(before.cancelled, before.orders + before.cancelled),
        'share',
        state,
      ),
      cancelledWorth: f('cancelledWorth', 'money'),
      unfinished: f('unfinished', 'count'),
    },
    byCancelReason: input.cancelReasons.toSorted(
      (a, b) => b.orders - a.orders || a.reason.localeCompare(b.reason),
    ),
    series: [seriesOf(frame, 'givenBack', 'money', input.days, input.earlier, summed('givenBack'))],
    pendingRefunds:
      now.pendingRefunds > 0 ? { count: now.pendingRefunds, cents: now.pendingRefundCents } : null,
  };
}

// ------------------------------------------------------------------ Codes (A222)

export interface CodeFacts {
  couponId: string;
  code: string;
  firstOrderOnly: boolean;
  uses: number;
  gaveAway: number;
  firstOrders: number;
  paid: number;
  givenBack: number;
  onTheWay: number;
  onTheWayCents: number;
}

export function codesSection(
  frame: Frame,
  input: { codes: CodeFacts[]; earlierCodes: CodeFacts[]; totals: Totals; earlierTotals: Totals },
): CodesSection {
  const used = input.codes.filter((code) => code.uses > 0 || code.onTheWay > 0);
  const sum = (rows: CodeFacts[], key: 'uses' | 'gaveAway') =>
    rows.reduce((total, row) => total + row[key], 0);
  const state = wasStateOf(frame, input.earlierTotals.orders > 0);
  const uses = sum(used, 'uses');
  const earlierUses = sum(input.earlierCodes, 'uses');
  const gaveAway = sum(used, 'gaveAway');
  const earlierGaveAway = sum(input.earlierCodes, 'gaveAway');
  // A222.5: full price is food + delivery fees, before any discount.
  const fullPrice = input.totals.food + input.totals.deliveryFees;
  const earlierFullPrice = input.earlierTotals.food + input.earlierTotals.deliveryFees;
  const rows: CodeRow[] = used
    .toSorted((a, b) => b.gaveAway - a.gaveAway || a.code.localeCompare(b.code))
    .map((code) => ({
      coupon: { id: code.couponId, code: code.code, firstOrderOnly: code.firstOrderOnly },
      uses: figure(code.uses, null, 'count', 'off'),
      gaveAway: figure(code.gaveAway, null, 'money', 'off'),
      firstOrders: figure(code.firstOrders, null, 'count', 'off'),
      paid: figure(code.paid, null, 'money', 'off'),
      averagePaid: figure(
        code.uses > 0 ? roundHalfUp(code.paid, code.uses) : null,
        null,
        'money',
        'off',
      ),
      givenBack: figure(code.givenBack, null, 'money', 'off'),
      netPaid: figure(code.paid - code.givenBack, null, 'money', 'off'),
      onTheWay: code.onTheWay > 0 ? { count: code.onTheWay, cents: code.onTheWayCents } : null,
    }));
  return {
    section: 'codes',
    ...envelopeOf(frame, rows.length === 0),
    figures: {
      gaveAway: figure(gaveAway, earlierGaveAway, 'money', state),
      uses: figure(uses, earlierUses, 'count', state),
      ordersShare: figure(
        ratio(uses, input.totals.orders),
        ratio(earlierUses, input.earlierTotals.orders),
        'share',
        state,
      ),
      ...(frame.shape.money && {
        fullPrice: figure(fullPrice, earlierFullPrice, 'money', state),
        shareOfFullPrice: figure(
          ratio(gaveAway, fullPrice),
          ratio(earlierGaveAway, earlierFullPrice),
          'share',
          state,
        ),
      }),
    },
    rows,
  };
}

// ------------------------------------------------------------------ Campaigns (A223)

export interface CampaignFacts {
  id: string;
  title: string;
  placement: string;
  firstDay: IsoDate;
  lastDay: IsoDate;
  couponId: string | null;
  code: string | null;
  uses: number;
  gaveAway: number;
  firstOrders: number;
  paid: number;
  featuredDishes: number;
  featuredQuantity: number;
  featuredOrders: number;
}

const daysBetween = (from: IsoDate, to: IsoDate) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

export function campaignsSection(
  frame: Frame,
  input: { campaigns: CampaignFacts[]; today: IsoDate },
): CampaignsSection {
  const { exact, money } = frame.shape;
  const rows: CampaignRow[] = input.campaigns.map((c) => {
    const days = daysBetween(c.firstDay, c.lastDay);
    const codeHidden = tooFewOrders(c.uses, exact);
    const quantityHidden = tooFewOrders(c.featuredOrders, exact);
    return {
      campaign: { id: c.id, title: c.title, placement: c.placement },
      liveDays: { first: c.firstDay, last: c.lastDay, days, ofRange: frame.range.days },
      includesToday: c.lastDay === input.today,
      code:
        c.couponId && c.code
          ? {
              coupon: { id: c.couponId, code: c.code },
              uses: codeHidden ? SUPPRESSED : figure(c.uses, null, 'count', 'off'),
              gaveAway: codeHidden ? SUPPRESSED : figure(c.gaveAway, null, 'money', 'off'),
              firstOrders: shown(
                figure(c.firstOrders, null, 'count', 'off'),
                codeHidden ? 0 : c.firstOrders,
                exact,
              ),
              ...(money && { paid: figure(c.paid, null, 'money', 'off') }),
            }
          : null,
      featured:
        c.featuredDishes > 0
          ? {
              dishes: c.featuredDishes,
              quantity: quantityHidden
                ? SUPPRESSED
                : figure(c.featuredQuantity, null, 'count', 'off'),
              perDay: quantityHidden ? null : Math.round((c.featuredQuantity / days) * 10) / 10,
            }
          : null,
    };
  });
  return { section: 'campaigns', ...envelopeOf(frame, rows.length === 0), rows };
}

// ------------------------------------------------------------------ Dishes (A224)

export interface DishFacts {
  id: string;
  name: string;
  cuisine: Cuisine;
  sold: number;
  itemSales: number;
  orders: number;
}

export const TOP_DISHES = 10;

export function dishesSection(
  frame: Frame,
  input: { dishes: DishFacts[]; query: Pick<DishesQuery, 'sort' | 'cuisine'> },
): DishesSection {
  const { exact, money } = frame.shape;
  // Sorting by sales would rank by money a role without read-sales can't see.
  const sort = money ? input.query.sort : 'sold';
  const filtered = input.dishes.filter(
    (dish) => input.query.cuisine === 'all' || dish.cuisine === input.query.cuisine.toUpperCase(),
  );
  const allSales = input.dishes.reduce((total, dish) => total + dish.itemSales, 0);
  const ranked = filtered.toSorted((a, b) =>
    sort === 'sales'
      ? b.itemSales - a.itemSales || a.name.localeCompare(b.name)
      : b.sold - a.sold || a.name.localeCompare(b.name),
  );
  const covered = ranked.map((_, index) => index).filter((index) => index >= TOP_DISHES);
  const { hidden, sumHidden } = suppressSet(
    ranked.map((dish) => dish.orders),
    covered,
    exact,
  );
  // Hidden rows sort after the visible ones, by name, so their order ranks nothing small.
  const order = [
    ...ranked.map((dish, index) => ({ dish, index })).filter(({ index }) => !hidden.has(index)),
    ...ranked
      .map((dish, index) => ({ dish, index }))
      .filter(({ index }) => hidden.has(index))
      .toSorted((a, b) => a.dish.name.localeCompare(b.dish.name)),
  ];
  const rows: DishRow[] = order.map(({ dish, index }, position) => {
    const row: DishRow = {
      rank: position + 1,
      dish: { id: dish.id, name: dish.name, cuisine: dish.cuisine },
      sold: hidden.has(index) ? SUPPRESSED : figure(dish.sold, null, 'count', 'off'),
    };
    if (money) {
      row.itemSales = figure(dish.itemSales, null, 'money', 'off');
      row.shareOfFood = figure(ratio(dish.itemSales, allSales), null, 'share', 'off');
    }
    return row;
  });
  const rest = ranked.slice(TOP_DISHES);
  const restSold = rest.reduce((total, dish) => total + dish.sold, 0);
  // The sum is a count too: from fewer than 5 orders (at most the rows' orders together, and
  // at most the dishes sold) it is hidden like any other.
  const restOrders = rest.reduce((total, dish) => total + dish.orders, 0);
  const restHidden = sumHidden || tooFewOrders(Math.min(restOrders, restSold), exact);
  const restSales = rest.reduce((total, dish) => total + dish.itemSales, 0);
  const totalSold = filtered.reduce((total, dish) => total + dish.sold, 0);
  const totalSales = filtered.reduce((total, dish) => total + dish.itemSales, 0);
  return {
    section: 'dishes',
    ...envelopeOf(frame, filtered.length === 0),
    sort,
    cuisine: input.query.cuisine,
    rows,
    others:
      rest.length > 0
        ? {
            dishes: rest.length,
            sold: restHidden ? SUPPRESSED : figure(restSold, null, 'count', 'off'),
            ...(money && { itemSales: figure(restSales, null, 'money', 'off') }),
          }
        : null,
    ...(exact && {
      totals: {
        sold: figure(totalSold, null, 'count', 'off'),
        ...(money && { itemSales: figure(totalSales, null, 'money', 'off') }),
      },
    }),
  };
}

// ------------------------------------------------------------------ Delivery and kitchen (A225)

export interface DoorMinutes {
  day: IsoDate;
  minutes: number;
}

const sortedMinutes = (rows: readonly DoorMinutes[]) =>
  rows.map((row) => row.minutes).toSorted((a, b) => a - b);

/** Median and "9 in 10 within", none with fewer than 5 deliveries (A225.6). */
export function doorFigures(rows: readonly DoorMinutes[]) {
  const sorted = sortedMinutes(rows);
  if (sorted.length < TOO_FEW_DELIVERIES) return { median: null, p90: null, sorted };
  return { median: nearestRank(sorted, 0.5), p90: nearestRank(sorted, 0.9), sorted };
}

export function deliverySection(
  frame: Frame,
  input: OrderFigures & { minutes: DoorMinutes[]; earlierMinutes: DoorMinutes[] },
): DeliverySection {
  const { now, before } = totalsOf(input);
  const state = wasStateOf(frame, before.orders > 0);
  const door = doorFigures(input.minutes);
  const earlierDoor = doorFigures(input.earlierMinutes);
  const promised = now.onTime + now.late;
  const earlierPromised = before.onTime + before.late;
  const f = (key: keyof Totals) => figure(now[key], before[key], 'count', state);
  return {
    section: 'delivery',
    ...envelopeOf(frame, now.delivered === 0),
    figures: {
      delivered: f('delivered'),
      doorMedian: figure(door.median, earlierDoor.median, 'minutes', state),
      doorP90: figure(door.p90, earlierDoor.p90, 'minutes', state),
      onTime: figure(
        ratio(now.onTime, promised),
        ratio(before.onTime, earlierPromised),
        'share',
        state,
      ),
      onTimeCount: f('onTime'),
      late: f('late'),
      refused: f('refused'),
    },
    tooFew:
      door.sorted.length > 0 && door.sorted.length < TOO_FEW_DELIVERIES
        ? { minutes: door.sorted }
        : null,
    series: [
      seriesOf(
        frame,
        'doorMedian',
        'minutes',
        input.minutes,
        input.earlierMinutes,
        (rows) => doorFigures(rows).median,
      ),
      seriesOf(
        frame,
        'doorP90',
        'minutes',
        input.minutes,
        input.earlierMinutes,
        (rows) => doorFigures(rows).p90,
      ),
    ],
  };
}

// ------------------------------------------------------------------ Couriers (A226)

export interface CourierFacts {
  id: string;
  name: string;
  onlineSeconds: number;
  deliveries: number;
  roadSeconds: number[];
  earned: number;
}

/** Deliveries per hour online, one decimal kept. */
const perHour = (deliveries: number, seconds: number) =>
  seconds > 0 ? Math.round((deliveries / (seconds / 3600)) * 10) / 10 : null;

export interface DeliveryDay {
  day: IsoDate;
}

export function couriersSection(
  frame: Frame,
  input: {
    couriers: CourierFacts[];
    earlierCouriers: CourierFacts[];
    deliveryDays: DeliveryDay[];
    earlierDeliveryDays: DeliveryDay[];
  },
): CouriersSection {
  const active = input.couriers.filter((c) => c.onlineSeconds > 0 || c.deliveries > 0 || c.earned);
  const earlierActive = input.earlierCouriers.filter(
    (c) => c.onlineSeconds > 0 || c.deliveries > 0 || c.earned,
  );
  const sum = (rows: CourierFacts[], key: 'onlineSeconds' | 'deliveries' | 'earned') =>
    rows.reduce((total, row) => total + row[key], 0);
  const state = wasStateOf(frame, earlierActive.length > 0);
  const online = sum(active, 'onlineSeconds');
  const deliveries = sum(active, 'deliveries');
  const earlierOnline = sum(earlierActive, 'onlineSeconds');
  const earlierDeliveries = sum(earlierActive, 'deliveries');
  const rows: CourierRow[] = active
    .toSorted((a, b) => b.onlineSeconds - a.onlineSeconds || a.name.localeCompare(b.name))
    .map((c) => ({
      courier: { id: c.id, name: c.name },
      online: c.onlineSeconds,
      deliveries: c.deliveries,
      deliveriesPerHour: perHour(c.deliveries, c.onlineSeconds),
      roadAverage:
        c.roadSeconds.length > 0
          ? roundHalfUp(
              c.roadSeconds.reduce((total, seconds) => total + seconds, 0),
              c.roadSeconds.length,
            )
          : null,
      earned: c.earned,
    }));
  return {
    section: 'couriers',
    ...envelopeOf(frame, rows.length === 0),
    figures: {
      couriers: figure(active.length, earlierActive.length, 'count', state),
      online: figure(online, earlierOnline, 'duration', state),
      deliveries: figure(deliveries, earlierDeliveries, 'count', state),
      deliveriesPerHour: figure(
        perHour(deliveries, online),
        perHour(earlierDeliveries, earlierOnline),
        'rate',
        state,
      ),
      earned: figure(sum(active, 'earned'), sum(earlierActive, 'earned'), 'money', state),
    },
    series: [
      seriesOf(
        frame,
        'deliveries',
        'count',
        input.deliveryDays,
        input.earlierDeliveryDays,
        (days) => days.length,
      ),
    ],
    rows,
  };
}

// ------------------------------------------------------------------ Today so far (A215)

export function todaySoFar(input: {
  day: IsoDate;
  asOf: string;
  today: Totals;
  minutes: DoorMinutes[];
  compareDay: IsoDate;
  until: string;
  earlier: Totals;
  shape: Shape;
}): TodaySoFar {
  const { today, earlier, shape } = input;
  const ladder = ladderOf(today);
  const door = doorFigures(input.minutes);
  return {
    day: input.day,
    asOf: input.asOf,
    orders: today.orders,
    cardOrders: today.cardOrders,
    cashOrders: today.cashOrders,
    ...(shape.money && { sales: ladder.sales, average: ladder.average }),
    refunds: { cents: today.givenBack, orders: today.givenBackOrders },
    onTheWay: {
      count: today.onTheWay,
      ...(shape.money && { cents: today.onTheWayCents }),
    },
    cancelled: today.cancelled,
    unfinished: today.unfinished,
    delivery:
      door.sorted.length === 0
        ? null
        : door.median === null
          ? { tooFew: true, minutes: door.sorted }
          : { tooFew: false, median: door.median },
    refused: today.refused,
    compare: {
      day: input.compareDay,
      until: input.until,
      orders: earlier.orders,
      ...(shape.money && { sales: ladderOf(earlier).sales }),
    },
  };
}

// ------------------------------------------------------------------ the envelope

function envelopeOf(frame: Frame, empty: boolean) {
  return { range: frame.range, comparison: frame.comparison, empty, asOf: frame.asOf };
}
