import { isDeployedProduction } from '@/server/deployment';
import {
  type CaseKind,
  type CaseStatus,
  type DishProblem,
  type HelpOffer,
  type QueueFlag,
  type ReportCategory,
  SERIOUS_CATEGORIES,
  SUPPORT_LIMITS,
  URGENT_INCIDENT_KINDS,
  type IncidentKind,
} from './schema';

/*
 * Pure rules for F10 (contract §1–§4, §6): the figures a customer may get back, what is still
 * refundable, what "Get help" offers and until when, due times counted in open minutes, the
 * case moves, the flags, decision totals and the warning text check. No database, no clock.
 */

type Env = Record<string, string | undefined>;

// ------------------------------------------------------------------ test knobs (B12)

export interface SupportTimings {
  helpWindowHours: number;
  courierWindowDays: number;
  dueScale: number;
  noReplyHours: number;
  warningDelayHours: number;
  photoRetentionDays: number;
  demoBotSeconds: number;
  creditMonths: number;
}

export const SUPPORT_DEFAULTS: SupportTimings = {
  helpWindowHours: 24,
  courierWindowDays: 7,
  dueScale: 1,
  noReplyHours: 24,
  warningDelayHours: 24,
  photoRetentionDays: 180,
  demoBotSeconds: 60,
  creditMonths: 12,
};

const KNOB_KEYS = [
  'helpWindowHours',
  'courierWindowDays',
  'dueScale',
  'noReplyHours',
  'warningDelayHours',
  'photoRetentionDays',
  'demoBotSeconds',
  'creditMonths',
] as const satisfies readonly (keyof SupportTimings)[];
const KNOBS: Record<keyof SupportTimings, string> = {
  helpWindowHours: 'HELP_WINDOW_HOURS',
  courierWindowDays: 'COURIER_REPORT_WINDOW_DAYS',
  dueScale: 'SUPPORT_DUE_SCALE',
  noReplyHours: 'HELP_NO_REPLY_HOURS',
  warningDelayHours: 'COURIER_WARNING_DELAY_HOURS',
  photoRetentionDays: 'SUPPORT_PHOTO_RETENTION_DAYS',
  demoBotSeconds: 'DEMO_SUPPORT_BOT_SECONDS',
  creditMonths: 'STORE_CREDIT_MONTHS',
};
const isOn = (value: string | undefined) => value === '1' || value === 'true';

/**
 * The story's values, or shorter ones under F7's test-only flag (`FOODZ_TEST_TIMING=1`), never on
 * a production deployment. Every knob may only shorten (the due scale only shrink); retention may
 * be 0 in tests (G4.1). The database keeps the story's values as its own outer fence.
 */
export function supportTimings(env: Env = process.env): SupportTimings {
  const timings = { ...SUPPORT_DEFAULTS };
  if (!isOn(env.FOODZ_TEST_TIMING) || isDeployedProduction(env)) return timings;
  for (const key of KNOB_KEYS) {
    const raw = env[KNOBS[key]];
    if (raw === undefined || raw === '') continue;
    const value = Number(raw);
    const floor =
      key === 'photoRetentionDays' || key === 'warningDelayHours' ? 0 : Number.MIN_VALUE;
    if (Number.isFinite(value) && value >= floor && value <= SUPPORT_DEFAULTS[key])
      timings[key] = value;
  }
  return timings;
}

// ------------------------------------------------------------------ figures (M1)

/** Half up, for positive integers in BigInt: (2n + d) / 2d. */
export function roundHalfUpBig(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n || numerator < 0n) throw new RangeError('figures are never negative');
  return (2n * numerator + denominator) / (2n * denominator);
}

export interface DishFacts {
  unitPriceCents: number;
  count: number;
  promoEligible: boolean;
  /** Σ price × quantity over the order's promo-eligible lines (E). */
  eligibleCents: number;
  /** The food discount: the promo or the store credit (D), never free delivery. */
  discountCents: number;
  taxRateBps: number;
}

/**
 * M1.1: (price × count) less its share of the food discount, plus tax at the order's rate, worked
 * exactly and rounded half up once. A share is spread over the lines the code applied to, in
 * proportion to their price.
 */
export function dishFigure(facts: DishFacts): number {
  const pc = BigInt(facts.unitPriceCents) * BigInt(facts.count);
  const tax = BigInt(10_000 + facts.taxRateBps);
  if (facts.promoEligible && facts.discountCents > 0 && facts.eligibleCents > 0) {
    const eligible = BigInt(facts.eligibleCents);
    const left = eligible - BigInt(Math.min(facts.discountCents, facts.eligibleCents));
    return Number(roundHalfUpBig(pc * left * tax, eligible * 10_000n));
  }
  return Number(roundHalfUpBig(pc * tax, 10_000n));
}

/** M1.3: "Half" is the figure ÷ 2, rounded half up (2,353 → 1,177). */
export const halfOf = (figure: number) => Number(roundHalfUpBig(BigInt(figure), 2n));

/** M1.3: the delivery fee actually paid. */
export const lateFigure = (order: { deliveryFeeCents: number; deliveryDiscountCents: number }) =>
  Math.max(0, order.deliveryFeeCents - order.deliveryDiscountCents);

// ------------------------------------------------------------------ what's left (M2)

export type MoneyRoute = 'card' | 'credit' | 'sample' | 'demo';

export interface PaymentFacts {
  paymentMethod: 'CASH' | 'CARD';
  paymentStatus: 'UNPAID' | 'PAID' | 'PARTIALLY_REFUNDED' | 'REFUNDED';
  status: string;
  totalCents: number;
  hasPaymentIntent: boolean;
  demo: boolean;
}

/** U4: card back to the card, cash as credit; sample cards and demo orders never touch Stripe. */
export function routeOf(order: PaymentFacts): MoneyRoute {
  if (order.demo) return 'demo';
  if (order.paymentMethod === 'CASH') return 'credit';
  return order.hasPaymentIntent ? 'card' : 'sample';
}

/**
 * M2.1: what was paid. A card's figure is Stripe's received amount (read live by the caller),
 * never more than the total; cash is the total once delivered and marked paid (lead decision 3).
 */
export function paidCentsOf(order: PaymentFacts, stripeReceivedCents: number | null): number {
  const route = routeOf(order);
  if (route === 'card') return Math.min(order.totalCents, Math.max(0, stripeReceivedCents ?? 0));
  if (route === 'credit') {
    return order.status === 'DELIVERED' && order.paymentStatus !== 'UNPAID' ? order.totalCents : 0;
  }
  return order.paymentStatus === 'UNPAID' && route === 'sample' ? 0 : order.totalCents;
}

/** M2.1: paid − refunded (theirs and ours) − credited, never below zero. */
export const refundableNow = (money: {
  paidCents: number;
  externalRefundedCents: number;
  oursCents: number;
  creditedCents: number;
}) =>
  Math.max(
    0,
    money.paidCents - money.externalRefundedCents - money.oursCents - money.creditedCents,
  );

// ------------------------------------------------------------------ offers and windows (S1)

export interface OfferFacts {
  status: string;
  placedAt: Date | null;
  arrivalToMinutes: number | null;
  pickedUpAt: Date | null;
  deliveredAt: Date | null;
  disputed: boolean;
  hasCourier: boolean;
  courierIsCustomer: boolean;
  refundCase: boolean;
  courierReport: boolean;
  orderHelp: { cancel: boolean; late: boolean };
}

export interface Offers {
  offers: HelpOffer[];
  /** Refunds: until 24 hours after delivery. */
  window: { endsAt: Date; closed: boolean } | null;
  /** Reports about the courier: from pickup to 7 days after delivery. */
  courierWindow: { endsAt: Date | null; closed: boolean } | null;
  /** Minutes after the latest promised time it was delivered, or null when on time. */
  lateMinutes: number | null;
  promisedEnd: Date | null;
}

const MINUTE = 60_000;

export function promisedEndOf(
  facts: Pick<OfferFacts, 'placedAt' | 'arrivalToMinutes'>,
): Date | null {
  if (!facts.placedAt || facts.arrivalToMinutes === null) return null;
  return new Date(facts.placedAt.getTime() + facts.arrivalToMinutes * MINUTE);
}

/** The story's "What Get help offers" table (S1, U1, U13, U18). */
export function helpOffers(facts: OfferFacts, now: Date, timings = SUPPORT_DEFAULTS): Offers {
  const promisedEnd = promisedEndOf(facts);
  const pastPromise = promisedEnd !== null && now.getTime() > promisedEnd.getTime();
  const offers: HelpOffer[] = [];
  let window: Offers['window'] = null;
  let courierWindow: Offers['courierWindow'] = null;
  let lateMinutes: number | null = null;
  const courierOffered = facts.hasCourier && !facts.courierIsCustomer;

  switch (facts.status) {
    case 'PLACED':
      offers.push('cancel-self');
      break;
    case 'ACCEPTED':
    case 'PREPARING':
    case 'READY':
      if (!facts.orderHelp.cancel) offers.push('cancel');
      if (pastPromise && !facts.orderHelp.late) offers.push('late-now');
      break;
    case 'PICKED_UP':
      if (pastPromise && !facts.orderHelp.late) offers.push('late-now');
      if (courierOffered) {
        courierWindow = { endsAt: null, closed: false };
        if (!facts.courierReport) offers.push('courier');
      }
      break;
    case 'DELIVERED': {
      if (!facts.deliveredAt) break;
      const delivered = facts.deliveredAt.getTime();
      const refundEnd = new Date(delivered + timings.helpWindowHours * 60 * MINUTE);
      const courierEnd = new Date(delivered + timings.courierWindowDays * 24 * 60 * MINUTE);
      window = { endsAt: refundEnd, closed: now.getTime() > refundEnd.getTime() };
      if (promisedEnd && delivered > promisedEnd.getTime()) {
        lateMinutes = Math.ceil((delivered - promisedEnd.getTime()) / MINUTE);
      }
      if (!window.closed && !facts.refundCase && !facts.disputed) {
        offers.push('food');
        if (lateMinutes !== null) offers.push('late');
        offers.push('never-arrived');
      }
      if (courierOffered) {
        courierWindow = { endsAt: courierEnd, closed: now.getTime() > courierEnd.getTime() };
        if (!courierWindow.closed && !facts.courierReport) offers.push('courier');
      }
      break;
    }
    default:
      break;
  }
  offers.push('call');
  return { offers, window, courierWindow, lateMinutes, promisedEnd };
}

// ------------------------------------------------------------------ due times (Q2)

export interface DueBudget {
  minutes: number;
  amberMinutes: number;
  urgent: boolean;
}

export type DueSubject =
  | { kind: 'ORDER_HELP' }
  | {
      kind: 'REFUND';
      requestKind: 'food' | 'late' | 'never-arrived' | 'phone';
      minutesSinceDelivery: number | null;
    }
  | { kind: 'ABOUT_COURIER'; category: ReportCategory }
  | { kind: 'FROM_COURIER'; incident: IncidentKind };

/** Q2.1's table. */
export function dueBudget(subject: DueSubject, scale = 1): DueBudget {
  const scaled = (minutes: number, amber: number, urgent: boolean): DueBudget => ({
    minutes: Math.max(1, Math.round(minutes * scale)),
    amberMinutes: Math.round(amber * scale),
    urgent,
  });
  switch (subject.kind) {
    case 'ORDER_HELP':
      return scaled(5, 2, true);
    case 'FROM_COURIER':
      return URGENT_INCIDENT_KINDS.includes(subject.incident)
        ? scaled(5, 5, true)
        : scaled(480, 120, false);
    case 'ABOUT_COURIER':
      return SERIOUS_CATEGORIES.includes(subject.category)
        ? scaled(120, 30, false)
        : scaled(480, 120, false);
    case 'REFUND':
    default:
      return subject.requestKind === 'never-arrived' &&
        subject.minutesSinceDelivery !== null &&
        subject.minutesSinceDelivery <= 60
        ? scaled(10, 5, true)
        : scaled(30, 10, false);
  }
}

/**
 * Q2.2: `minutes` of open time after `start`, walking the store's openings. A case sent while the
 * kitchen is closed counts from the next opening. With no opening in the next week the clock runs
 * on the wall.
 */
export function addOpenMinutes(
  start: Date,
  minutes: number,
  ranges: readonly [number, number][],
): Date {
  let left = minutes * MINUTE;
  const from = start.getTime();
  for (const [open, close] of ranges) {
    if (close <= from) continue;
    const begin = Math.max(open, from);
    if (close - begin >= left) return new Date(begin + left);
    left -= close - begin;
  }
  return new Date(from + minutes * MINUTE);
}

/** The open minutes between two instants (0 when `to` is before `from`). */
export function openMinutesBetween(
  from: Date,
  to: Date,
  ranges: readonly [number, number][],
): number {
  const a = from.getTime();
  const b = to.getTime();
  if (b <= a) return 0;
  const ms = ranges.reduce(
    (sum, [open, close]) => sum + Math.max(0, Math.min(close, b) - Math.max(open, a)),
    0,
  );
  return Math.floor(ms / MINUTE);
}

export type DueTone = 'ok' | 'soon' | 'late' | 'paused' | 'waiting' | 'hold' | 'closed';

export interface DueFacts {
  status: CaseStatus;
  dueAt: Date | null;
  amberMinutes: number;
  closedAt: Date | null;
  /** An urgent case counts wall minutes and never pauses with the kitchen (U2). */
  urgent?: boolean;
}

/** Where a case stands against its clock, in open minutes (design 0's due timers). */
export function dueState(
  facts: DueFacts,
  now: Date,
  ranges: readonly [number, number][],
  storeOpen: boolean,
): { tone: DueTone; minutes: number } {
  if (facts.status === 'NEEDS_INFO') return { tone: 'waiting', minutes: 0 };
  if (facts.status === 'ON_HOLD') return { tone: 'hold', minutes: 0 };
  if (!facts.dueAt || !['SENT', 'IN_REVIEW'].includes(facts.status))
    return { tone: 'closed', minutes: 0 };
  if (facts.urgent) {
    const gap = Math.floor((facts.dueAt.getTime() - now.getTime()) / 60_000);
    if (facts.dueAt.getTime() <= now.getTime()) return { tone: 'late', minutes: Math.max(1, -gap) };
    if (gap < 1) return { tone: 'late', minutes: 0 };
    return { tone: gap <= facts.amberMinutes ? 'soon' : 'ok', minutes: gap };
  }
  if (facts.dueAt.getTime() <= now.getTime()) {
    return { tone: 'late', minutes: Math.max(1, openMinutesBetween(facts.dueAt, now, ranges)) };
  }
  const left = openMinutesBetween(now, facts.dueAt, ranges);
  if (!storeOpen) return { tone: 'paused', minutes: left };
  // Less than a minute left reads "Due now" in the late tone, never "0 min" (B11).
  if (left < 1) return { tone: 'late', minutes: 0 };
  return { tone: left <= facts.amberMinutes ? 'soon' : 'ok', minutes: left };
}

// ------------------------------------------------------------------ cases (Q1.2, A71)

/** Mirrors `app_case_move_allowed` in the database. */
export function caseMoveAllowed(kind: CaseKind, from: CaseStatus, to: CaseStatus): boolean {
  if (from === to) return true;
  const open = from === 'SENT' || from === 'IN_REVIEW';
  if (from === 'SENT' && to === 'IN_REVIEW') return true;
  if (from === 'IN_REVIEW' && to === 'SENT') return true;
  if (open && to === 'NEEDS_INFO') return kind === 'REFUND';
  if (from === 'NEEDS_INFO' && ['IN_REVIEW', 'SENT', 'CLOSED_NO_REPLY'].includes(to))
    return kind === 'REFUND';
  if ((open || from === 'NEEDS_INFO') && to === 'ON_HOLD') return kind === 'REFUND';
  if (from === 'ON_HOLD' && (to === 'SENT' || to === 'CLOSED')) return kind === 'REFUND';
  if (open && ['APPROVED', 'PART_APPROVED', 'REJECTED'].includes(to)) return kind === 'REFUND';
  if (open && (to === 'UPHELD' || to === 'DISMISSED')) return kind === 'ABOUT_COURIER';
  if (open && to === 'CLOSED') return kind !== 'ABOUT_COURIER';
  if ((open || from === 'NEEDS_INFO') && to === 'WITHDRAWN')
    return kind === 'REFUND' || kind === 'ORDER_HELP';
  return false;
}

export const holderIdle = (activeAt: Date | null, now: Date) =>
  activeAt !== null && now.getTime() - activeAt.getTime() >= SUPPORT_LIMITS.idleMinutes * MINUTE;

// ------------------------------------------------------------------ flags (U11, U16)

export interface CustomerStats {
  requests30d: number;
  neverArrived90d: number;
  paid90dCents: number;
  back90dCents: number;
}

export function customerFlags(stats: CustomerStats): QueueFlag[] {
  const flags: QueueFlag[] = [];
  if (stats.requests30d >= 3) flags.push('frequent-requests');
  if (
    stats.back90dCents >= 3_000 &&
    stats.paid90dCents > 0 &&
    stats.back90dCents * 4 >= stats.paid90dCents
  ) {
    flags.push('high-refunds');
  }
  if (stats.neverArrived90d >= 2) flags.push('never-arrived-repeat');
  return flags;
}

export const courierFlagged = (upheld30d: number) => upheld30d >= 3;

// ------------------------------------------------------------------ decisions (A73)

export type Choice = 'all' | 'half' | 'none' | 'other';

export function choiceCents(choice: Choice, figure: number, otherCents?: number): number | null {
  switch (choice) {
    case 'all':
      return figure;
    case 'half':
      return halfOf(figure);
    case 'none':
      return 0;
    case 'other':
    default:
      return otherCents !== undefined && otherCents >= 0 && otherCents <= figure
        ? otherCents
        : null;
  }
}

export interface PlannedLine {
  figureCents: number;
  approvedCents: number;
  added: boolean;
}

/**
 * The outcome of a decision: nothing approved is a rejection (D21); everything asked approved in
 * full is approved (extra lines too); anything less is a part approval.
 */
export function decisionOutcome(lines: readonly PlannedLine[]): {
  totalCents: number;
  outcome: 'approved' | 'part-approved' | 'rejected';
  status: 'APPROVED' | 'PART_APPROVED' | 'REJECTED';
} {
  const totalCents = lines.reduce((sum, line) => sum + line.approvedCents, 0);
  if (totalCents === 0) return { totalCents, outcome: 'rejected', status: 'REJECTED' };
  const full = lines
    .filter((line) => !line.added)
    .every((line) => line.approvedCents === line.figureCents);
  return full
    ? { totalCents, outcome: 'approved', status: 'APPROVED' }
    : { totalCents, outcome: 'part-approved', status: 'PART_APPROVED' };
}

// ------------------------------------------------------------------ warnings (A79.2, P69.4)

/** Which detail must come out of a courier's warning or suspension reason, if any. */
export function warningProblem(
  text: string,
  facts: { orderNumber: string; customerName: string | null },
): 'order-number' | 'customer-name' | null {
  const number = facts.orderNumber.replace(/^[A-Z]-?/i, '');
  const digits = new RegExp(`(^|[^0-9])${escape(number)}([^0-9]|$)`);
  if (
    number &&
    (digits.test(text) || text.toUpperCase().includes(facts.orderNumber.toUpperCase()))
  ) {
    return 'order-number';
  }
  const names = (facts.customerName ?? '')
    .split(/\s+/)
    .map((part) => part.replace(/[^\p{L}'-]/gu, ''))
    .filter((part) => part.length >= 2);
  const words = new Set(text.toLowerCase().split(/[^\p{L}'-]+/u));
  if (names.some((name) => words.has(name.toLowerCase()))) return 'customer-name';
  return null;
}

const escape = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ------------------------------------------------------------------ the request card (S3.2)

export interface CardFacts {
  status: CaseStatus;
  outcome: string | null;
  reviewed: boolean;
  route: MoneyRoute;
  moneyState: string | null;
  decisionOutcome: string | null;
}

export type CardState =
  | 'sent'
  | 'inReview'
  | 'needsInfo'
  | 'onHold'
  | 'approvedCard'
  | 'refunded'
  | 'refundDelayed'
  | 'approvedCredit'
  | 'creditInstead'
  | 'partlyApproved'
  | 'notApproved'
  | 'lookedInto'
  | 'withdrawn'
  | 'closedNoReply'
  | 'closedDisputeLost';

export function cardState(facts: CardFacts): CardState {
  switch (facts.status) {
    case 'SENT':
    case 'IN_REVIEW':
      return facts.reviewed ? 'inReview' : 'sent';
    case 'NEEDS_INFO':
      return 'needsInfo';
    case 'ON_HOLD':
      return 'onHold';
    case 'WITHDRAWN':
      return 'withdrawn';
    case 'CLOSED_NO_REPLY':
      return 'closedNoReply';
    case 'REJECTED':
      return 'notApproved';
    case 'CLOSED':
      return facts.outcome === 'dispute-lost' ? 'closedDisputeLost' : 'lookedInto';
    case 'APPROVED':
    case 'PART_APPROVED': {
      if (facts.moneyState === 'credit-instead') return 'creditInstead';
      if (facts.moneyState === 'failed') return 'refundDelayed';
      if (facts.status === 'PART_APPROVED') return 'partlyApproved';
      if (facts.moneyState === 'refunded' || facts.moneyState === 'sample') {
        return facts.moneyState === 'refunded' ? 'refunded' : 'approvedCard';
      }
      return facts.moneyState === 'credited' ? 'approvedCredit' : 'approvedCard';
    }
    default:
      return 'sent';
  }
}

export const DISH_PROBLEM_ORDER: readonly DishProblem[] = [
  'missing',
  'wrong',
  'damaged',
  'cold',
  'other',
];
