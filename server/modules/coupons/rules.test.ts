import { describe, expect, it } from 'vitest';
import {
  CODE_ALPHABET,
  type CouponTerms,
  couponStatusOf,
  figuresOf,
  givesMoreAway,
  guessable,
  isBig,
  locksFor,
  madeUpCode,
  termsFromInput,
  termsToForm,
  usesParts,
  useStatusOf,
} from './rules';
import { couponTermsInput } from './schema';
import { givesWords, minimumWords, usesWords, whoWords } from './text';

const ZONE = 'America/New_York';
const at = (iso: string) => new Date(iso);
const T = at('2026-12-04T22:30:00Z');

const kbbq5: CouponTerms = {
  code: 'KBBQ5',
  description: '$5 off Korean dishes over $25',
  type: 'FIXED',
  value: 500,
  maxDiscountCents: null,
  cuisines: ['KOREAN'],
  minSubtotalCents: 2500,
  firstOrderOnly: false,
  usageLimit: 100,
  perUserLimit: 1,
  startsAt: at('2026-11-01T00:00:00Z'),
  endsAt: at('2027-01-03T22:30:00Z'),
};

describe('couponStatusOf', () => {
  const row = {
    isActive: true,
    startsAt: at('2026-12-01T00:00:00Z'),
    endsAt: at('2026-12-10T00:00:00Z'),
    usageLimit: 10,
    usedCount: 0,
  };

  it('puts Ended over Off over Used up over Scheduled over On', () => {
    expect(couponStatusOf(row, T)).toBe('on');
    expect(couponStatusOf({ ...row, startsAt: at('2026-12-05T00:00:00Z') }, T)).toBe('scheduled');
    expect(couponStatusOf({ ...row, usedCount: 10, startsAt: at('2026-12-05T00:00:00Z') }, T)).toBe(
      'used-up',
    );
    expect(couponStatusOf({ ...row, usedCount: 10, isActive: false }, T)).toBe('off');
    expect(couponStatusOf({ ...row, isActive: false, endsAt: T }, T)).toBe('ended');
  });
});

const more = (next: Partial<CouponTerms>, switchingOn = false) =>
  givesMoreAway(kbbq5, { ...kbbq5, ...next }, switchingOn);

describe('givesMoreAway', () => {
  it('always asks on create and when switching on', () => {
    expect(givesMoreAway(null, kbbq5).more).toBe(true);
    expect(more({}, true)).toEqual({ more: true, fields: ['switch'] });
  });

  it.each([
    ['a higher amount', { value: 700 }, ['discount']],
    ['another kind', { type: 'PERCENT' as const, value: 1 }, ['discount']],
    ['a lower minimum', { minSubtotalCents: 2000 }, ['minimum']],
    ['the minimum removed', { minSubtotalCents: 0 }, ['minimum']],
    ['a higher total', { usageLimit: 200 }, ['usageLimit']],
    ['the total removed', { usageLimit: null }, ['usageLimit']],
    ['a higher per-customer limit', { perUserLimit: 2 }, ['perUserLimit']],
    ['a cuisine added', { cuisines: ['KOREAN', 'THAI'] as CouponTerms['cuisines'] }, ['cuisines']],
    ['every dish from chosen ones', { cuisines: [] }, ['cuisines']],
    ['a sooner start', { startsAt: at('2026-10-01T00:00:00Z') }, ['starts']],
    ['a later end', { endsAt: at('2027-02-01T00:00:00Z') }, ['ends']],
    ['the end removed', { endsAt: null }, ['ends']],
  ])('gives more away with %s', (_, next, fields) => {
    expect(more(next)).toEqual({ more: true, fields });
  });

  it.each([
    ['a lower amount', { value: 300 }],
    ['a higher minimum', { minSubtotalCents: 3000 }],
    ['a lower total', { usageLimit: 50 }],
    ['a sooner end', { endsAt: at('2026-12-20T00:00:00Z') }],
    ['the description', { description: 'New words' }],
    ['the code', { code: 'KBBQ6' }],
  ])('gives nothing more with %s', (_, next) => {
    expect(more(next).more).toBe(false);
  });

  it('treats a higher or removed "Up to" as more, and first order off as more', () => {
    const pct: CouponTerms = { ...kbbq5, type: 'PERCENT', value: 20, maxDiscountCents: 800 };
    expect(givesMoreAway(pct, { ...pct, maxDiscountCents: 1000 }).fields).toEqual(['discount']);
    expect(givesMoreAway(pct, { ...pct, maxDiscountCents: null }).fields).toEqual(['discount']);
    const first = { ...kbbq5, firstOrderOnly: true };
    expect(givesMoreAway(first, { ...first, firstOrderOnly: false }).fields).toEqual([
      'firstOrderOnly',
    ]);
  });
});

describe('terms both ways', () => {
  it('reads the form in store time and gives it back', () => {
    const input = couponTermsInput.parse({
      code: { value: 'thai 20', generated: false },
      description: '20% off Thai dishes until 9 pm',
      discount: { kind: 'percent', percent: 20, maxCents: 800 },
      cuisines: ['THAI'],
      minSubtotalCents: 0,
      who: 'everyone',
      usageLimit: 200,
      perUserLimit: 1,
      starts: { kind: 'at', date: '2026-12-04', time: '18:00' },
      ends: { kind: 'at', date: '2026-12-04', time: '21:00' },
    });
    const { terms, problems } = termsFromInput(input, null, T, ZONE);
    expect(problems).toEqual([]);
    expect(terms).toMatchObject({
      code: 'THAI20',
      type: 'PERCENT',
      value: 20,
      startsAt: at('2026-12-04T23:00:00Z'),
      endsAt: at('2026-12-05T02:00:00Z'),
    });
    if (!terms) throw new Error('expected terms');
    expect(termsToForm(terms, ZONE)).toMatchObject({
      code: 'THAI20',
      discount: { kind: 'percent', percent: 20, maxCents: 800 },
      starts: { date: '2026-12-04', time: '18:00' },
      ends: { date: '2026-12-04', time: '21:00' },
    });
  });

  it('keeps an untouched start and end to the second (A112, staff acceptance S2)', () => {
    // The seed's times carry seconds; the form shows and sends whole minutes.
    const stored = {
      startsAt: at('2026-12-05T01:13:27.512Z'),
      endsAt: at('2026-12-31T10:13:42.250Z'),
    };
    const shown = termsToForm({ ...kbbq5, ...stored }, ZONE);
    const input = couponTermsInput.parse({
      code: { value: shown.code, generated: false },
      description: shown.description,
      discount: { kind: 'amount', cents: 700 },
      cuisines: shown.cuisines,
      minSubtotalCents: shown.minSubtotalCents,
      who: shown.who,
      usageLimit: shown.usageLimit,
      perUserLimit: shown.perUserLimit,
      starts: { kind: 'at', date: shown.starts.date, time: shown.starts.time },
      ends: { kind: 'at', date: shown.ends?.date, time: shown.ends?.time },
    });
    const { terms, problems } = termsFromInput(input, stored, T, ZONE);
    expect(problems).toEqual([]);
    expect(terms?.startsAt).toEqual(stored.startsAt);
    expect(terms?.endsAt).toEqual(stored.endsAt);

    // A moved end is the minute she typed.
    const moved = couponTermsInput.parse({
      ...input,
      ends: { kind: 'at', date: '2026-12-31', time: '06:00' },
    });
    expect(termsFromInput(moved, stored, T, ZONE).terms?.endsAt).toEqual(
      at('2026-12-31T11:00:00Z'),
    );
  });

  it('refuses CREDIT-, a past start and an end before now', () => {
    const input = couponTermsInput.parse({
      code: { value: 'CREDIT-ABCD', generated: false },
      description: 'x',
      discount: { kind: 'amount', cents: 500 },
      cuisines: [],
      minSubtotalCents: 0,
      who: 'firstOrder',
      usageLimit: null,
      perUserLimit: null,
      starts: { kind: 'at', date: '2026-12-04', time: '16:00' },
      ends: { kind: 'at', date: '2026-12-04', time: '17:00' },
    });
    const { problems, terms } = termsFromInput(input, null, T, ZONE);
    expect(problems.map((p) => ('why' in p ? p.why : p.code))).toEqual([
      'CODE_RESERVED',
      'start-past',
      'end-past',
    ]);
    expect(terms).toBeNull();
  });

  it('requires an "Up to" at 50% or more and keeps first order at one per customer', () => {
    const base = {
      code: { value: 'HALF', generated: false },
      description: 'Half off',
      discount: { kind: 'percent', percent: 50, maxCents: null },
      cuisines: [],
      minSubtotalCents: 0,
      who: 'firstOrder',
      usageLimit: null,
      perUserLimit: 2,
      starts: { kind: 'now' },
      ends: { kind: 'none' },
    };
    const result = couponTermsInput.safeParse(base);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message)).toEqual([
      'Set an "Up to" amount for 50% or more.',
      'Set to 1 by First order only.',
    ]);
    expect(
      couponTermsInput.safeParse({ ...base, code: { value: 'ab', generated: false } }).success,
    ).toBe(false);
  });
});

describe('locks, uses and figures', () => {
  it('locks the code and type once used or redeemed', () => {
    expect(locksFor({ usedCount: 0, redemptions: 0 })).toEqual({
      code: false,
      type: false,
      uses: 0,
    });
    expect(locksFor({ usedCount: 0, redemptions: 1 })).toMatchObject({ code: true, type: true });
  });

  it('words the uses, a late payment over the limit included', () => {
    expect(
      usesWords(usesParts({ usedCount: 37, onHold: 1, used: 36, usageLimit: 100 })).words,
    ).toBe('37 of 100 · 1 on hold');
    expect(
      usesWords(usesParts({ usedCount: 12, onHold: 0, used: 12, usageLimit: null })).words,
    ).toBe('12 · no limit');
    expect(
      usesWords(usesParts({ usedCount: 101, onHold: 0, used: 101, usageLimit: 100 })).words,
    ).toBe('101 of 100 (1 kept by a late payment)');
  });

  it('counts figures from used uses only, and what was set directly', () => {
    const rows = [
      {
        redemptionStatus: 'REDEEMED' as const,
        orderStatus: 'DELIVERED',
        cancelReason: null,
        userId: 'm',
        discountCents: 500,
        orderTotalCents: 4862,
        firstOrder: true,
      },
      {
        redemptionStatus: 'REDEEMED' as const,
        orderStatus: 'DELIVERED',
        cancelReason: null,
        userId: 'h',
        discountCents: 500,
        orderTotalCents: 5000,
        firstOrder: false,
      },
      {
        redemptionStatus: 'RELEASED' as const,
        orderStatus: 'CANCELLED',
        cancelReason: 'customer',
        userId: 'e',
        discountCents: 500,
        orderTotalCents: 3000,
        firstOrder: false,
      },
    ];
    expect(figuresOf(rows, 2)).toMatchObject({
      usedCount: 2,
      givenBack: 1,
      gaveAwayCents: 1000,
      ordersTotalCents: 9862,
      averageCents: 4931,
      customers: 2,
      firstOrders: 1,
      countedDirectly: 0,
    });
    expect(figuresOf([], 100)).toMatchObject({
      counted: 100,
      countedDirectly: 100,
      averageCents: null,
    });
    expect(
      useStatusOf({
        redemptionStatus: 'RELEASED',
        orderStatus: 'FAILED',
        cancelReason: 'payment-expired',
      }),
    ).toBe('given-back-unpaid');
    expect(
      useStatusOf({ redemptionStatus: 'RELEASED', orderStatus: 'FAILED', cancelReason: null }),
    ).toBe('given-back-failed');
  });
});

describe('words of the terms', () => {
  it('reads what a coupon gives, its minimum and who', () => {
    expect(givesWords(kbbq5)).toBe('$5 off Korean dishes');
    expect(
      givesWords({ type: 'PERCENT', value: 20, maxDiscountCents: 800, cuisines: ['THAI'] }),
    ).toBe('20% off Thai dishes, up to $8');
    expect(
      givesWords({ type: 'FREE_DELIVERY', value: 0, maxDiscountCents: null, cuisines: [] }),
    ).toBe('Free delivery');
    expect(minimumWords(kbbq5)).toBe('Orders over $25 of Korean dishes');
    expect(minimumWords({ minSubtotalCents: 0, cuisines: [] })).toBe('Every order');
    expect(whoWords({ firstOrderOnly: true, perUserLimit: 1 })).toBe('First order only');
    expect(whoWords({ firstOrderOnly: false, perUserLimit: null })).toBe('Everyone');
  });
});

describe('guessing, big coupons and made-up codes', () => {
  it('warns about a short, generous code without a per-customer limit', () => {
    expect(guessable({ code: 'HALF', type: 'PERCENT', value: 30, perUserLimit: null })).toBe(true);
    expect(guessable({ code: 'HALF', type: 'PERCENT', value: 30, perUserLimit: 1 })).toBe(false);
    expect(guessable({ code: 'HALFOFFNOW', type: 'PERCENT', value: 30, perUserLimit: null })).toBe(
      false,
    );
    expect(isBig({ type: 'FIXED', value: 2500 })).toBe(true);
    expect(isBig({ type: 'PERCENT', value: 49 })).toBe(false);
  });

  it('makes up 8 characters without 0, O, 1 or I', () => {
    let n = 0;
    const code = madeUpCode(() => n++ % CODE_ALPHABET.length);
    expect(code).toHaveLength(8);
    expect(code).not.toMatch(/[01OI]/);
    expect(CODE_ALPHABET).not.toMatch(/[01OI]/);
  });
});
