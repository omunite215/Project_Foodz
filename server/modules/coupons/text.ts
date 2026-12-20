import { CUISINE_LABELS, formatPrice, offerTimeLeft, plural } from '@/lib/format';
import { toStoreWall } from '@/lib/store-time';
import type { Cuisine } from '@/server/db/enums';
import {
  clockZoneWords,
  dateTimeWords,
  dayWords,
  sameStoreDay,
  windowWords,
} from '@/server/modules/promotions/words';
import type { CouponTerms, TermsField, TermsProblem } from './rules';
import type { CouponStatus, UseStatus } from './schema';

/*
 * Every coupon word the staff screens take from the server (design 5 and 6, contract §10–§12).
 */

const money = formatPrice;
/** "$8" for whole dollars, "$7.50" otherwise (the list's short form). */
const shortMoney = (cents: number) => (cents % 100 === 0 ? `$${cents / 100}` : formatPrice(cents));

const cuisineList = (cuisines: readonly Cuisine[]) => {
  const names = cuisines.map((c) => CUISINE_LABELS[c]);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
};

/** "$5 off Korean dishes" · "20% off Thai dishes, up to $8" · "10% off, up to $10" · "Free delivery". */
export function givesWords(
  terms: Pick<CouponTerms, 'type' | 'value' | 'maxDiscountCents' | 'cuisines'>,
  /** "short" for lists ("$9 off"); "full" for sentences about money ("$9.00 off", design 6.4). */
  form: 'short' | 'full' = 'short',
): string {
  if (terms.type === 'FREE_DELIVERY') return 'Free delivery';
  const cash = form === 'full' ? money : shortMoney;
  const off = terms.type === 'PERCENT' ? `${terms.value}% off` : `${cash(terms.value)} off`;
  const dishes = terms.cuisines.length > 0 ? ` ${cuisineList(terms.cuisines)} dishes` : '';
  const upTo =
    terms.type === 'PERCENT' && terms.maxDiscountCents !== null
      ? `, up to ${cash(terms.maxDiscountCents)}`
      : '';
  return `${off}${dishes}${upTo}`;
}

/** "Orders over $25 of Korean dishes" · "Orders over $15" · "Every order". */
export function minimumWords(terms: Pick<CouponTerms, 'minSubtotalCents' | 'cuisines'>): string {
  if (terms.minSubtotalCents === 0) return 'Every order';
  const of = terms.cuisines.length > 0 ? ` of ${cuisineList(terms.cuisines)} dishes` : '';
  return `Orders over ${shortMoney(terms.minSubtotalCents)}${of}`;
}

/**
 * "What customers see" (design 6.3): the cart row's own countdown, "Ends in 29 days" · "Ends in
 * 5 h" (F3's OfferCountdown, lib/format); null with no end, or once it's over.
 */
export const customerEndsWords = (endsAt: Date | null, now: Date): string | null =>
  endsAt ? offerTimeLeft(endsAt.toISOString(), now) : null;

/** "For example, a cart with $12.50 of Korean dishes." · "… with $7.50."; null with no minimum. */
export function exampleCartWords(
  terms: Pick<CouponTerms, 'minSubtotalCents' | 'cuisines'>,
): string | null {
  if (terms.minSubtotalCents <= 0) return null;
  const example = Math.round(terms.minSubtotalCents / 2);
  const of = terms.cuisines.length > 0 ? ` of ${cuisineList(terms.cuisines)} dishes` : '';
  return `For example, a cart with ${formatPrice(example)}${of}.`;
}

/** "Everyone" · "1 per customer" · "First order only". */
export function whoWords(terms: Pick<CouponTerms, 'firstOrderOnly' | 'perUserLimit'>): string {
  if (terms.firstOrderOnly) return 'First order only';
  return terms.perUserLimit === null ? 'Everyone' : `${terms.perUserLimit} per customer`;
}

/** "37 of 100 · 1 on hold" · "12 · no limit" · "101 of 100 (1 kept by a late payment)". */
export function usesWords(facts: {
  counted: number;
  onHold: number;
  limit: number | null;
  keptByLatePayment: number;
}): { words: string; spoken: string } {
  const base =
    facts.limit === null ? `${facts.counted} · no limit` : `${facts.counted} of ${facts.limit}`;
  const late =
    facts.keptByLatePayment > 0 ? ` (${facts.keptByLatePayment} kept by a late payment)` : '';
  const hold = facts.onHold > 0 ? ` · ${facts.onHold} on hold` : '';
  const words = `${base}${late}${hold}`;
  const spokenBase =
    facts.limit === null
      ? `${facts.counted} used, no limit`
      : `${facts.counted} of ${facts.limit} used`;
  return {
    words,
    spoken: `${spokenBase}${late}${facts.onHold > 0 ? `, ${facts.onHold} on hold` : ''}`,
  };
}

export const COUPON_STATUS_NAMES: Record<CouponStatus, string> = {
  on: 'On',
  scheduled: 'Scheduled',
  off: 'Off',
  ended: 'Ended',
  'used-up': 'Used up',
};

/** A13.5: an end at 12:00 am reads as the day before being the last one. */
const isMidnight = (at: Date, zone: string) => toStoreWall(at, zone).time === '00:00';

/** An end's day, "Sun, Dec 20", or its time when that's today, "2:40 pm" (design 0). */
const endDayWords = (at: Date, zone: string, now: Date) =>
  sameStoreDay(at, now, zone) ? clockZoneWords(at, zone) : dayWords(at, zone, now);

/** The words beside the status chip (design 5.3), and the spoken phrase. */
export function couponStatusWords(
  facts: {
    status: CouponStatus;
    startsAt: Date;
    endsAt: Date | null;
    disabledAt: Date | null;
    disabledBy: string | null;
    usedCount: number;
    usageLimit: number | null;
  },
  now: Date,
  zone: string,
): { words: string; spoken: string } {
  const name = COUPON_STATUS_NAMES[facts.status];
  switch (facts.status) {
    case 'on': {
      if (!facts.endsAt) return { words: 'no end', spoken: 'On, no end' };
      const words = isMidnight(facts.endsAt, zone)
        ? `last day ${dayWords(new Date(facts.endsAt.getTime() - 60_000), zone, now)}`
        : `ends ${endDayWords(facts.endsAt, zone, now)}`;
      return { words, spoken: `On, ${words}` };
    }
    case 'scheduled': {
      const words = `starts ${dateTimeWords(facts.startsAt, zone, now)}`;
      return { words, spoken: `Scheduled, ${words}` };
    }
    case 'off': {
      const since = facts.disabledAt
        ? sameStoreDay(facts.disabledAt, now, zone)
          ? clockZoneWords(facts.disabledAt, zone)
          : dateTimeWords(facts.disabledAt, zone, now)
        : null;
      const by = facts.disabledBy;
      const words = [since ? `since ${since}` : null, by].filter(Boolean).join(' · ') || 'Off';
      return { words, spoken: `Off${since ? ` since ${since}` : ''}${by ? `, by ${by}` : ''}` };
    }
    case 'ended': {
      const words = facts.endsAt ? dayWords(facts.endsAt, zone, now) : 'Ended';
      return { words, spoken: `${name}, ${words}` };
    }
    default: {
      const words = `${facts.usedCount} of ${facts.usageLimit ?? facts.usedCount} used`;
      return { words, spoken: `Used up, ${words}` };
    }
  }
}

/** "THAI20 ended Fri, Dec 4, 9:00 pm. Change its end to use it again." */
export const endedWords = (code: string, endsAt: Date, now: Date, zone: string) =>
  `${code} ended ${dateTimeWords(endsAt, zone, now)}. Change its end to use it again.`;

/** "KBBQ5 · $5 off Korean dishes over $25 · until Sun, Jan 3, 2027" (the campaign code picker). */
export function pickerWords(
  facts: {
    code: string;
    description: string | null;
    status: 'on' | 'scheduled';
    startsAt: Date;
    endsAt: Date | null;
  },
  now: Date,
  zone: string,
): { option: string; dates: string } {
  const what = facts.description ?? '';
  let dates: string;
  if (facts.status === 'scheduled') {
    dates = facts.endsAt
      ? windowWords(facts.startsAt, facts.endsAt, zone, now)
      : `starts ${dateTimeWords(facts.startsAt, zone, now)}`;
  } else {
    dates = facts.endsAt ? `until ${endDayWords(facts.endsAt, zone, now)}` : 'no end';
  }
  return { option: [facts.code, what, dates].filter(Boolean).join(' · '), dates };
}

// ------------------------------------------------------------------ changes (review, history)

export const TERMS_LABELS: Record<string, string> = {
  code: 'Code',
  type: 'Discount',
  value: 'Amount off',
  maxDiscountCents: 'Up to',
  cuisines: 'Dishes',
  minSubtotalCents: 'Minimum order',
  firstOrderOnly: 'Who',
  usageLimit: 'Uses in total',
  perUserLimit: 'Uses per customer',
  startsAt: 'Starts',
  endsAt: 'Ends',
  description: 'What customers read',
};

const isCuisine = (value: unknown): value is Cuisine =>
  value === 'KOREAN' || value === 'THAI' || value === 'VIETNAMESE';

const scalar = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : JSON.stringify(value);

/** One stored value as the review and the history read it. */
export function termValueWords(
  field: string,
  value: unknown,
  type: string | null,
  now: Date,
  zone: string,
): string {
  if (value === null || value === undefined) {
    if (field === 'endsAt') return 'no end';
    if (field === 'usageLimit' || field === 'perUserLimit') return 'no limit';
    if (field === 'maxDiscountCents') return 'no cap';
    return 'none';
  }
  switch (field) {
    case 'value':
      return type === 'PERCENT'
        ? `${scalar(value)}%`
        : type === 'FREE_DELIVERY'
          ? 'free delivery'
          : money(Number(value));
    case 'maxDiscountCents':
    case 'minSubtotalCents':
      return money(Number(value));
    case 'type':
      return value === 'PERCENT' ? '% off' : value === 'FIXED' ? '$ off' : 'Free delivery';
    case 'cuisines':
      return Array.isArray(value) && value.length > 0
        ? cuisineList(value.filter(isCuisine))
        : 'Every dish';
    case 'firstOrderOnly':
      return value ? 'First order only' : 'Everyone';
    case 'startsAt':
    case 'endsAt':
      return typeof value === 'string' ? dateTimeWords(new Date(value), zone, now) : scalar(value);
    case 'description':
      return `'${scalar(value)}'`;
    default:
      return scalar(value);
  }
}

export interface Change {
  field: string;
  old: unknown;
  new: unknown;
}

export function changeLines(
  changes: readonly Change[],
  type: string | null,
  now: Date,
  zone: string,
): { label: string; from: string; to: string }[] {
  return changes.map((change) => {
    const label =
      change.field === 'value' && type === 'PERCENT'
        ? 'Percent off'
        : (TERMS_LABELS[change.field] ?? change.field);
    return {
      label,
      from: termValueWords(change.field, change.old, type, now, zone),
      to: termValueWords(change.field, change.new, type, now, zone),
    };
  });
}

/** "Uses in total 100 → 200" */
export const changeSentence = (line: { label: string; from: string; to: string }) =>
  `${line.label} ${line.from} → ${line.to}`;

/** The created entry's detail line: "20% off Thai dishes, up to $8 · 1 per customer · 200 in total · …". */
export function termsSummary(terms: CouponTerms, now: Date, zone: string): string {
  const dates = terms.endsAt
    ? windowWords(terms.startsAt, terms.endsAt, zone, now)
    : `from ${dateTimeWords(terms.startsAt, zone, now)}, no end`;
  return [
    givesWords(terms),
    terms.minSubtotalCents > 0 ? minimumWords(terms) : null,
    whoWords(terms),
    terms.usageLimit !== null ? `${terms.usageLimit} in total` : null,
    dates,
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface CouponHistoryFacts {
  kind: 'created' | 'updated' | 'switched-off' | 'switched-on' | 'undone' | 'used-up';
  actorName: string | null;
  actorKind: string;
  stepUp: string;
  lines: { label: string; from: string; to: string }[];
  summary: string | null;
}

export function couponHistoryWords(facts: CouponHistoryFacts): {
  lines: string[];
  details: string[];
  codeChecked: boolean;
} {
  const by = facts.actorKind === 'system' ? 'Foodz' : (facts.actorName ?? 'staff');
  const checked = facts.stepUp === 'entered' || facts.stepUp === 'window';
  const tail = checked ? ' · code checked' : '';
  switch (facts.kind) {
    case 'created':
      return {
        lines: [`Created by ${by}${tail}`],
        details: facts.summary ? [facts.summary] : [],
        codeChecked: checked,
      };
    case 'updated':
      return {
        lines: facts.lines.length
          ? facts.lines.map((line) => `${changeSentence(line)} · ${by}${tail}`)
          : [`Changed by ${by}${tail}`],
        details: [],
        codeChecked: checked,
      };
    case 'switched-off':
      return { lines: [`Switched off by ${by}`], details: [], codeChecked: false };
    case 'switched-on':
      return { lines: [`Switched on by ${by}${tail}`], details: [], codeChecked: checked };
    case 'undone':
      return { lines: [`Switched on again by ${by} (undo)`], details: [], codeChecked: false };
    default:
      return {
        lines: ['Used up: the last use was taken (automatic)'],
        details: [],
        codeChecked: false,
      };
  }
}

// ------------------------------------------------------------------ uses (design 6.6)

export const USE_STATUS_WORDS: Record<UseStatus, (orderNumber: string) => string> = {
  used: () => 'Used',
  'on-hold': (number) => `On hold · unpaid order ${number}`,
  'given-back-cancelled': () => 'Given back · order cancelled',
  'given-back-unpaid': () => 'Given back · not paid in time',
  'given-back-failed': () => "Given back · the payment didn't go through",
};

export function gaveWords(facts: {
  foodDiscountCents: number;
  deliveryDiscountCents: number;
  discountCents: number;
}) {
  if (facts.deliveryDiscountCents > 0 && facts.foodDiscountCents === 0) {
    return `Free delivery −${money(facts.deliveryDiscountCents)}`;
  }
  return `−${money(facts.discountCents)}`;
}

export const usesCountWords = (total: number) => (total === 0 ? 'No uses' : plural(total, 'use'));
export const usesCaption = (code: string, total: number) =>
  `Uses of ${code}, newest first, ${usesCountWords(total)}`;

export function figuresTiles(figures: {
  usedCount: number;
  onHold: number;
  givenBack: number;
  gaveAwayCents: number;
  ordersTotalCents: number;
  averageCents: number | null;
  customers: number;
  firstOrders: number;
}) {
  return [
    {
      label: 'Uses',
      valueWords: `${figures.usedCount} used`,
      subWords: `${figures.onHold} on hold · ${figures.givenBack} given back`,
    },
    { label: 'Gave away', valueWords: money(figures.gaveAwayCents), subWords: null },
    {
      label: 'Orders with it',
      valueWords: money(figures.ordersTotalCents),
      subWords: figures.averageCents === null ? null : `average ${money(figures.averageCents)}`,
    },
    {
      label: 'Customers',
      valueWords: String(figures.customers),
      subWords: plural(figures.firstOrders, 'first order'),
    },
  ];
}

export function countedWords(counted: number, withOrder: number): string | null {
  const direct = Math.max(0, counted - withOrder);
  if (direct === 0) return null;
  return `${plural(counted, 'use')} counted · ${withOrder} with an order. The other ${direct} ${direct === 1 ? 'was' : 'were'} set directly, not by orders.`;
}

export const REFUNDS_WORDS = "Refunds aren't subtracted.";

/** The demo admin reads only sample and demo customers' uses (S2). */
export const USES_DEMO_WORDS = "Only sample and demo customers' uses show in the demo.";

// ------------------------------------------------------------------ store credit (A116)

export function creditStatusWords(
  status: 'available' | 'on-hold' | 'used' | 'expired' | 'removed',
  facts: { useOrderNumber: string | null; endsAt: Date | null; removedReason: string | null },
  zone: string,
): string {
  switch (status) {
    case 'available':
      return 'Available';
    case 'on-hold':
      return `On hold for order ${facts.useOrderNumber ?? ''}`.trim();
    case 'used':
      return `Used on order ${facts.useOrderNumber ?? ''}`.trim();
    case 'expired':
      return facts.endsAt
        ? `Expired ${new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric' }).format(facts.endsAt)}`
        : 'Expired';
    default:
      return `Removed · ${removedReasonWords(facts.removedReason)}`;
  }
}

const REMOVED_REASONS: Record<string, string> = {
  mistake: 'Given by mistake',
  'given-by-mistake': 'Given by mistake',
  'account-deleted': 'Account deleted',
  duplicate: 'Given twice',
  other: 'Other reason',
};
export const removedReasonWords = (reason: string | null) =>
  (reason && REMOVED_REASONS[reason]) ?? 'Removed by staff';

export const last4Words = (last4: string) => ({
  words: `•••• ${last4}`,
  spoken: `Code ending ${Array.from(last4).join(' ')}`,
});

export const creditSummaryWords = (
  availableCents: number,
  customers: number,
  expiringCents: number,
) =>
  `Available: ${money(availableCents)} across ${plural(customers, 'customer')} · expiring in the next 30 days: ${money(expiringCents)}`;
export const CREDIT_DEMO_WORDS = "Only sample and demo customers' credit shows in the demo.";

// ------------------------------------------------------------------ previews (design 6.4, 6.5)

export function switchOffLines(facts: {
  code: string;
  campaigns: { title: string; placementShort: string; statusWord: string }[];
  heldOrders: string[];
  usedCount: number;
}): string[] {
  const lines = [
    `Customers who try ${facts.code} will read "${facts.code} isn't available any more, so it can't be used."`,
  ];
  for (const campaign of facts.campaigns) {
    lines.push(
      `${campaign.title} (${campaign.placementShort.toLowerCase()}, ${campaign.statusWord}) shows this code. It disappears from the site while the code is off.`,
    );
  }
  if (facts.heldOrders.length > 0) {
    const n = facts.heldOrders.length;
    lines.push(
      `${plural(n, 'unpaid order')} ${n === 1 ? 'holds' : 'hold'} ${facts.code} (order${n === 1 ? '' : 's'} ${facts.heldOrders.join(', ')}). ${n === 1 ? 'It keeps' : 'They keep'} the discount if ${n === 1 ? "it's" : "they're"} paid within 15 minutes.`,
    );
  }
  if (facts.usedCount === 0) lines.push(`${facts.code} hasn't been used yet.`);
  else if (facts.usedCount === 1)
    lines.push(`${facts.code} has been used once. That order keeps its discount.`);
  else
    lines.push(
      `${facts.code} has been used ${facts.usedCount} times. Those orders keep their discount.`,
    );
  return lines;
}

/** Quoted words as a sentence: no second full stop after words that end one already. */
const quoted = (words: string) => `'${words}'${/[.!?…]$/.test(words.trim()) ? '' : '.'}`;
export const campaignNamingWords = (title: string, subtitle: string) =>
  `${title} shows this code. Its subtitle says ${quoted(subtitle)} You can update it after saving.`;
export const campaignAlertWords = (title: string, subtitle: string) =>
  `${title} shows this code. Its subtitle says ${quoted(subtitle)} Update it?`;
export const cartsGetWords = (gives: string) => `Carts get ${gives} on their next quote.`;
export const inProgressWords = (code: string, orders: { number: string; cents: number }[]) => {
  if (orders.length === 0) return 'Orders already placed keep their discount.';
  const named = orders
    .slice(0, 3)
    .map((o) => `Order ${o.number} is in progress with ${code} and keeps ${money(o.cents)} off.`)
    .join(' ');
  return `Orders already placed keep their discount. ${named}`;
};

export const GUESSING_WARNING =
  'Short codes are easy to guess or share. Add a per-customer limit, a total limit, or use a longer code.';

const clock = (time: string) => {
  const [h = 0, m = 0] = time.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

export function termsProblemWords(problem: TermsProblem): string {
  if (problem.code === 'CODE_RESERVED') return 'CREDIT- is kept for store credit.';
  if (problem.code === 'SCHEDULE_INVALID') {
    switch (problem.why) {
      case 'start-past':
        return 'That time has passed. Choose a later start, or Now.';
      case 'end-past':
        return 'Choose an end later than now. To stop it now, switch it off.';
      case 'end-before-start':
        return 'Choose an end after the start.';
      default:
        return 'Enter a start date.';
    }
  }
  const day = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${problem.date}T12:00:00Z`));
  if (problem.code === 'TIME_DOES_NOT_EXIST') {
    return `${clock(problem.time)} doesn't exist on ${day}: clocks go forward from ${clock(problem.gapFrom)} to ${clock(problem.gapTo)}. Choose ${clock(problem.firstValid)} or later.`;
  }
  return `Choose which ${clock(problem.time)}.`;
}

// ------------------------------------------------------------------ refusals and notices (design 6.9)

export const COUPON_REFUSALS = {
  taken: (code: string, status: string, endsAt: Date | null, now: Date, zone: string) => {
    const state =
      status === 'ended' && endsAt
        ? `ended ${new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric' }).format(endsAt)}`
        : status === 'off'
          ? 'switched off'
          : status === 'used-up'
            ? 'used up'
            : status === 'scheduled'
              ? 'scheduled'
              : 'on';
    void now;
    return `${code} is already a code (${state}). Codes can't be reused, because old orders show them.`;
  },
  takenRace: (code: string, by: string | null) =>
    `${code} was just created by ${by ?? 'another admin'}.`,
  generatedRetaken: (code: string) => `The code it made up was just taken, so it's now ${code}.`,
  locked: (uses: number) =>
    `Used ${plural(uses, 'time')}. The code and discount type can't change, because orders keep them. Create a new coupon instead.`,
  belowUses: (uses: number) =>
    `${uses} ${uses === 1 ? 'has' : 'have'} already used it. The total can't be lower than ${uses}.`,
  inUse:
    'Coupons that have been used or advertised are kept for the record. Switch it off instead.',
  storeCredit: "Store credit can't be changed here. Open its case to remove it.",
  stale: (
    by: string,
    at: Date,
    lines: { label: string; from: string; to: string }[],
    now: Date,
    zone: string,
  ) => {
    // "at 5:12 pm" today, "on Tue, Dec 1, 2:54 pm" another day (staff acceptance N6).
    const when = sameStoreDay(at, now, zone)
      ? `at ${clockZoneWords(at, zone)}`
      : `on ${dateTimeWords(at, zone, now)}`;
    const what = lines.length
      ? `: ${lines.map((l) => changeSentence({ ...l, label: l.label.toLowerCase() })).join(', ')}`
      : '';
    return `${by} changed this coupon ${when}${what}. Review the change, then save again.`;
  },
  undoWindowOver: 'The time to undo is over.',
  notYours: 'Only the person who switched it off can undo it.',
  state: (code: string, on: boolean) => (on ? `${code} is already on.` : `${code} is already off.`),
};

export const COUPON_NOTICES = {
  created: (code: string) => `${code} is created.`,
  saved: (code: string) => `${code} saved.`,
  off: (code: string) => `${code} is off.`,
  on: (code: string) => `${code} is on.`,
  onAgain: (code: string) => `${code} is on again.`,
  deleted: (code: string) => `${code} is deleted. The code can be used again.`,
};

export const SUPPORT_READ_ONLY =
  'Support can look up codes and their uses. Only an admin can change them.';
export const DEMO_READ_ONLY = 'Read-only in the demo';

/**
 * The coupon page's lock (design 6.2), counted as its header is ("4 uses · no limit"): orders
 * beyond the counted uses are named for why they don't count, "Used by 5 orders (1 given back)."
 */
export function lockWords(facts: {
  usedCount: number;
  orders: number;
  held: number;
  givenBack: number;
}): string {
  const why = [
    ...(facts.held > 0 ? [`${facts.held} on hold`] : []),
    ...(facts.givenBack > 0 ? [`${facts.givenBack} given back`] : []),
  ];
  const used =
    facts.orders > facts.usedCount && why.length > 0
      ? `Used by ${plural(facts.orders, 'order')} (${why.join(', ')}).`
      : `Used ${plural(Math.max(facts.usedCount, facts.orders), 'time')}.`;
  return `${used} The code and discount type can't change, because orders keep them. Create a new coupon instead.`;
}

export function headerWords(facts: {
  counted: number;
  limit: number | null;
  createdBy: string | null;
  createdAt: Date;
  version: number;
  now: Date;
  zone: string;
}): string {
  const uses =
    facts.limit === null
      ? `${plural(facts.counted, 'use')} · no limit`
      : `${facts.counted} of ${facts.limit} uses`;
  // A coupon with no creator came with the seed (the builder's "v1 · created by the seed").
  const by = `created by ${facts.createdBy ?? 'the seed'} on ${dayWords(facts.createdAt, facts.zone, facts.now)}`;
  return `${uses} · ${by} · v${facts.version}`;
}

export const COUPON_TAB_CAPTIONS: Record<string, string> = {
  on: 'Coupons that are on',
  scheduled: 'Scheduled coupons',
  off: 'Coupons that are off',
  ended: 'Ended coupons',
  credit: 'Store credit',
};
export const COUPON_SORT_CAPTIONS: Record<string, string> = {
  created: 'newest first',
  uses: 'most uses first',
  end: 'ending soonest first',
};
export const couponCountWords = (total: number) =>
  total === 0 ? 'No coupons' : plural(total, 'coupon');

export const FIELD_CHANGED_WORDS: Record<TermsField, string> = {
  switch: 'switching it on',
  discount: 'the discount',
  minimum: 'the minimum',
  usageLimit: 'uses in total',
  perUserLimit: 'uses per customer',
  cuisines: 'the dishes it covers',
  starts: 'the start',
  ends: 'the end',
  firstOrderOnly: 'who can use it',
};
