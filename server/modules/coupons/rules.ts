import { resolveStoreTime, toStoreWall } from '@/lib/store-time';
import type { Cuisine } from '@/server/db/enums';
import {
  COUPON_LIMITS,
  type CouponStatus,
  type CouponTermsForm,
  type CouponTermsInput,
} from './schema';

/*
 * Pure coupon rules (F12 §9, §12): the status from the record, the terms both ways between the
 * form and the row, what gives more away (the code step), the locks, the uses and figures, the
 * guessing warning and made-up codes.
 */

export type CouponKind = 'PERCENT' | 'FIXED' | 'FREE_DELIVERY';

/** A public coupon's terms as stored. */
export interface CouponTerms {
  code: string;
  description: string | null;
  type: CouponKind;
  value: number;
  maxDiscountCents: number | null;
  cuisines: Cuisine[];
  minSubtotalCents: number;
  firstOrderOnly: boolean;
  usageLimit: number | null;
  perUserLimit: number | null;
  startsAt: Date;
  endsAt: Date | null;
}

export interface StatusRow {
  isActive: boolean;
  startsAt: Date;
  endsAt: Date | null;
  usageLimit: number | null;
  usedCount: number;
}

/** First match wins: Ended > Off > Used up > Scheduled > On (open question 14). */
export function couponStatusOf(row: StatusRow, now: Date): CouponStatus {
  if (row.endsAt && row.endsAt <= now) return 'ended';
  if (!row.isActive) return 'off';
  if (row.usageLimit !== null && row.usedCount >= row.usageLimit) return 'used-up';
  if (row.startsAt > now) return 'scheduled';
  return 'on';
}

// ------------------------------------------------------------------ terms both ways

export type TermsProblem =
  | { field: 'starts' | 'ends'; code: 'SCHEDULE_INVALID'; why: string }
  | {
      field: 'starts' | 'ends';
      code: 'TIME_DOES_NOT_EXIST';
      time: string;
      date: string;
      gapFrom: string;
      gapTo: string;
      firstValid: string;
    }
  | {
      field: 'starts' | 'ends';
      code: 'TIME_AMBIGUOUS';
      time: string;
      date: string;
      choices: { fold: 'first' | 'second'; at: Date; abbr: string }[];
    }
  | { field: 'code'; code: 'CODE_RESERVED' };

/**
 * The form shows and sends whole minutes: a time left as it was keeps the stored instant to the
 * second, so an untouched start or end is neither listed as a change nor moved (staff acceptance
 * S2).
 */
const kept = (typed: Date | null, before: Date | null | undefined) =>
  typed && before && typed.getTime() === Math.floor(before.getTime() / 60_000) * 60_000
    ? before
    : typed;

/** The row a form means, and every rule it breaks that zod can't see. */
export function termsFromInput(
  input: CouponTermsInput,
  stored: { startsAt: Date; endsAt: Date | null } | null,
  now: Date,
  zone: string,
): { terms: CouponTerms | null; problems: TermsProblem[] } {
  const problems: TermsProblem[] = [];
  if (input.code.value.startsWith('CREDIT-'))
    problems.push({ field: 'code', code: 'CODE_RESERVED' });

  const resolve = (
    field: 'starts' | 'ends',
    value: { date: string; time: string; fold?: 'first' | 'second' },
  ) => {
    const wall = resolveStoreTime(value.date, value.time, zone, value.fold);
    if (wall.ok) return wall.at;
    if (wall.code === 'TIME_DOES_NOT_EXIST') {
      problems.push({
        field,
        code: wall.code,
        date: value.date,
        time: value.time,
        gapFrom: wall.gapFrom,
        gapTo: wall.gapTo,
        firstValid: wall.firstValid,
      });
    } else {
      problems.push({
        field,
        code: wall.code,
        date: value.date,
        time: value.time,
        choices: [
          { fold: 'first', ...wall.first },
          { fold: 'second', ...wall.second },
        ],
      });
    }
    return null;
  };

  let startsAt: Date | null = null;
  if (input.starts.kind === 'now') startsAt = now;
  else if (input.starts.kind === 'keep') startsAt = stored?.startsAt ?? null;
  else startsAt = kept(resolve('starts', input.starts), stored?.startsAt);
  if (input.starts.kind === 'keep' && !stored) {
    problems.push({ field: 'starts', code: 'SCHEDULE_INVALID', why: 'missing-start' });
  }
  if (
    input.starts.kind === 'at' &&
    startsAt &&
    startsAt <= now &&
    startsAt.getTime() !== stored?.startsAt.getTime()
  ) {
    problems.push({ field: 'starts', code: 'SCHEDULE_INVALID', why: 'start-past' });
  }
  const endsAt =
    input.ends.kind === 'none' ? null : kept(resolve('ends', input.ends), stored?.endsAt);
  const endChanged = endsAt !== null && endsAt.getTime() !== stored?.endsAt?.getTime();
  if (endsAt && endChanged && endsAt <= now) {
    problems.push({ field: 'ends', code: 'SCHEDULE_INVALID', why: 'end-past' });
  } else if (endsAt && startsAt && endsAt <= startsAt) {
    problems.push({ field: 'ends', code: 'SCHEDULE_INVALID', why: 'end-before-start' });
  }

  if (!startsAt || problems.some((p) => p.code !== 'CODE_RESERVED' && p.field === 'starts')) {
    return { terms: null, problems };
  }
  const d = input.discount;
  const terms: CouponTerms = {
    code: input.code.value,
    description: input.description,
    type: d.kind === 'percent' ? 'PERCENT' : d.kind === 'amount' ? 'FIXED' : 'FREE_DELIVERY',
    value: d.kind === 'percent' ? d.percent : d.kind === 'amount' ? d.cents : 0,
    maxDiscountCents: d.kind === 'percent' ? d.maxCents : null,
    cuisines: [...input.cuisines].toSorted(),
    minSubtotalCents: input.minSubtotalCents,
    firstOrderOnly: input.who === 'firstOrder',
    usageLimit: input.usageLimit,
    perUserLimit: input.who === 'firstOrder' ? 1 : input.perUserLimit,
    startsAt,
    endsAt,
  };
  return { terms, problems };
}

/** A stored coupon as the form's values, with the dates as the store's wall clock. */
export function termsToForm(row: CouponTerms, zone: string): CouponTermsForm {
  const wall = (at: Date) => {
    const w = toStoreWall(at, zone);
    return { date: w.date, time: w.time, fold: w.fold, abbr: w.abbr, at: at.toISOString() };
  };
  return {
    code: row.code,
    description: row.description,
    discount:
      row.type === 'PERCENT'
        ? { kind: 'percent', percent: row.value, maxCents: row.maxDiscountCents }
        : row.type === 'FIXED'
          ? { kind: 'amount', cents: row.value }
          : { kind: 'freeDelivery' },
    cuisines: [...row.cuisines].toSorted(),
    minSubtotalCents: row.minSubtotalCents,
    who: row.firstOrderOnly ? 'firstOrder' : 'everyone',
    usageLimit: row.usageLimit,
    perUserLimit: row.perUserLimit,
    starts: wall(row.startsAt),
    ends: row.endsAt ? wall(row.endsAt) : null,
  };
}

// ------------------------------------------------------------------ the code step (§12)

export type TermsField =
  | 'switch'
  | 'discount'
  | 'minimum'
  | 'usageLimit'
  | 'perUserLimit'
  | 'cuisines'
  | 'starts'
  | 'ends'
  | 'firstOrderOnly';

const higherOrRemoved = (before: number | null, after: number | null) =>
  before !== null && (after === null || after > before);

/** Whether `next` gives more away than `old` (create always does), and which fields do. */
export function givesMoreAway(
  old: CouponTerms | null,
  next: CouponTerms,
  switchingOn = false,
): { more: boolean; fields: TermsField[] } {
  if (!old) return { more: true, fields: [] };
  const fields: TermsField[] = [];
  if (switchingOn) fields.push('switch');
  if (old.type !== next.type) fields.push('discount');
  else if (
    next.value > old.value ||
    (old.type === 'PERCENT' && higherOrRemoved(old.maxDiscountCents, next.maxDiscountCents))
  ) {
    fields.push('discount');
  }
  if (next.minSubtotalCents < old.minSubtotalCents) fields.push('minimum');
  if (higherOrRemoved(old.usageLimit, next.usageLimit)) fields.push('usageLimit');
  if (higherOrRemoved(old.perUserLimit, next.perUserLimit)) fields.push('perUserLimit');
  const cuisineAdded = next.cuisines.some((c) => !old.cuisines.includes(c));
  const toEvery = old.cuisines.length > 0 && next.cuisines.length === 0;
  if (cuisineAdded || toEvery) fields.push('cuisines');
  if (next.startsAt < old.startsAt) fields.push('starts');
  if (old.endsAt !== null && (next.endsAt === null || next.endsAt > old.endsAt))
    fields.push('ends');
  if (old.firstOrderOnly && !next.firstOrderOnly) fields.push('firstOrderOnly');
  return { more: fields.length > 0, fields };
}

/** A12.3: big enough to alert on a burst (50% or more, or $25 or more off). */
export const isBig = (terms: Pick<CouponTerms, 'type' | 'value'>) =>
  (terms.type === 'PERCENT' && terms.value >= 50) ||
  (terms.type === 'FIXED' && terms.value >= 2500);

// ------------------------------------------------------------------ locks (§9.4)

export function locksFor(facts: { usedCount: number; redemptions: number }) {
  const locked = facts.usedCount > 0 || facts.redemptions > 0;
  return { code: locked, type: locked, uses: Math.max(facts.usedCount, facts.redemptions) };
}

// ------------------------------------------------------------------ uses and figures (A113.4, Z11)

export interface UseFacts {
  usedCount: number;
  onHold: number;
  used: number;
  usageLimit: number | null;
}

/** The parts of the uses words: "37 of 100 · 1 on hold", "101 of 100 (1 kept by a late payment)". */
export function usesParts(facts: UseFacts) {
  const counted = facts.usedCount;
  const over = facts.usageLimit !== null ? Math.max(0, counted - facts.usageLimit) : 0;
  return { counted, onHold: facts.onHold, limit: facts.usageLimit, keptByLatePayment: over };
}

export interface UseRowFacts {
  redemptionStatus: 'RESERVED' | 'REDEEMED' | 'RELEASED';
  orderStatus: string;
  cancelReason: string | null;
  userId: string | null;
  discountCents: number;
  orderTotalCents: number;
  firstOrder: boolean;
}

export function useStatusOf(
  row: Pick<UseRowFacts, 'redemptionStatus' | 'orderStatus' | 'cancelReason'>,
) {
  if (row.redemptionStatus === 'REDEEMED') return 'used' as const;
  if (row.redemptionStatus === 'RESERVED') return 'on-hold' as const;
  // An unpaid order past its time is closed as cancelled with this reason.
  if (row.cancelReason === 'payment-expired') return 'given-back-unpaid' as const;
  if (row.orderStatus === 'CANCELLED') return 'given-back-cancelled' as const;
  return 'given-back-failed' as const;
}

/** Z11.1: uses are held plus used; gave away and the totals count used uses only. */
export function figuresOf(rows: readonly UseRowFacts[], usedCount: number) {
  const used = rows.filter((r) => r.redemptionStatus === 'REDEEMED');
  const onHold = rows.filter((r) => r.redemptionStatus === 'RESERVED').length;
  const givenBack = rows.filter((r) => r.redemptionStatus === 'RELEASED').length;
  const gaveAwayCents = used.reduce((sum, r) => sum + r.discountCents, 0);
  const ordersTotalCents = used.reduce((sum, r) => sum + r.orderTotalCents, 0);
  const customers = new Set(
    used.map((r) => r.userId ?? `masked-${r.orderTotalCents}-${r.discountCents}`),
  ).size;
  return {
    usedCount: used.length,
    onHold,
    givenBack,
    gaveAwayCents,
    ordersTotalCents,
    averageCents: used.length > 0 ? Math.round(ordersTotalCents / used.length) : null,
    customers,
    firstOrders: used.filter((r) => r.firstOrder).length,
    counted: usedCount,
    countedDirectly: Math.max(0, usedCount - onHold - used.length),
  };
}

// ------------------------------------------------------------------ the guessing warning (A112.3)

export function guessable(
  terms: Pick<CouponTerms, 'code' | 'type' | 'value' | 'perUserLimit'>,
): boolean {
  const generous =
    (terms.type === 'PERCENT' && terms.value >= 30) ||
    (terms.type === 'FIXED' && terms.value >= 1500);
  return (
    terms.code.length < COUPON_LIMITS.guessableUnder && generous && terms.perUserLimit === null
  );
}

// ------------------------------------------------------------------ made-up codes (A117.4)

/** No 0, O, 1 or I, so a code read aloud or copied by hand stays right. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function madeUpCode(randomInt: (max: number) => number, length = 8): string {
  let code = '';
  for (let i = 0; i < length; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)] ?? 'A';
  return code;
}
