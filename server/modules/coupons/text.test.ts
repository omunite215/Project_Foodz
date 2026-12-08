import { describe, expect, it } from 'vitest';
import {
  COUPON_REFUSALS,
  campaignAlertWords,
  campaignNamingWords,
  cartsGetWords,
  couponStatusWords,
  customerEndsWords,
  exampleCartWords,
  givesWords,
  headerWords,
  lockWords,
  pickerWords,
} from './text';

const REST =
  "The code and discount type can't change, because orders keep them. Create a new coupon instead.";

describe("the coupon page's lock (design 6.2)", () => {
  it('counts as the header does, and names the orders that gave a use back', () => {
    // KBBQ5: 4 uses counted, 5 orders, 1 of them given back ("4 uses · no limit" above).
    expect(lockWords({ usedCount: 4, orders: 5, held: 0, givenBack: 1 })).toBe(
      `Used by 5 orders (1 given back). ${REST}`,
    );
    expect(lockWords({ usedCount: 4, orders: 6, held: 1, givenBack: 1 })).toBe(
      `Used by 6 orders (1 on hold, 1 given back). ${REST}`,
    );
    expect(lockWords({ usedCount: 3, orders: 3, held: 0, givenBack: 0 })).toBe(
      `Used 3 times. ${REST}`,
    );
    // Uses set directly, with no orders behind them.
    expect(lockWords({ usedCount: 100, orders: 0, held: 0, givenBack: 0 })).toBe(
      `Used 100 times. ${REST}`,
    );
    expect(lockWords({ usedCount: 1, orders: 1, held: 0, givenBack: 0 })).toBe(
      `Used 1 time. ${REST}`,
    );
  });
});

describe('the review and the header (design 6.1, 6.4)', () => {
  const zone = 'America/New_York';
  const now = new Date('2026-12-01T19:36:00Z');

  it('says what carts get in dollars and cents', () => {
    const terms = { type: 'FIXED' as const, value: 900, maxDiscountCents: null, cuisines: [] };
    expect(cartsGetWords(givesWords(terms, 'full'))).toBe(
      'Carts get $9.00 off on their next quote.',
    );
    // The list keeps its short form.
    expect(givesWords(terms)).toBe('$9 off');
  });

  it('names who created a coupon, the seed included', () => {
    const facts = {
      counted: 4,
      limit: null,
      createdAt: new Date('2026-12-01T15:00:00Z'),
      version: 1,
      now,
      zone,
    };
    expect(headerWords({ ...facts, createdBy: 'Foodz Admin' })).toBe(
      '4 uses · no limit · created by Foodz Admin on Tue, Dec 1 · v1',
    );
    expect(headerWords({ ...facts, createdBy: null })).toBe(
      '4 uses · no limit · created by the seed on Tue, Dec 1 · v1',
    );
  });
});

describe('an end today keeps its time (design 0)', () => {
  const zone = 'America/New_York';
  // Tue, Dec 1, 2026, 11:40 am in Boston; the code ends at 2:40 pm the same day.
  const now = new Date('2026-12-01T16:40:00Z');
  const today = new Date('2026-12-01T19:40:00Z');
  const later = new Date('2026-12-20T19:40:00Z');
  const on = {
    status: 'on' as const,
    startsAt: new Date('2026-11-20T15:00:00Z'),
    disabledAt: null,
    disabledBy: null,
    usedCount: 0,
    usageLimit: null,
  };

  it('in the coupon list', () => {
    expect(couponStatusWords({ ...on, endsAt: today }, now, zone)).toEqual({
      words: 'ends 2:40 pm',
      spoken: 'On, ends 2:40 pm',
    });
    expect(couponStatusWords({ ...on, endsAt: later }, now, zone).words).toBe('ends Sun, Dec 20');
  });

  it('in the campaign code picker and its card', () => {
    const code = { code: 'THAI20', description: '20% off Thai dishes', status: 'on' as const };
    expect(pickerWords({ ...code, startsAt: on.startsAt, endsAt: today }, now, zone)).toEqual({
      option: 'THAI20 · 20% off Thai dishes · until 2:40 pm',
      dates: 'until 2:40 pm',
    });
    expect(pickerWords({ ...code, startsAt: on.startsAt, endsAt: later }, now, zone).dates).toBe(
      'until Sun, Dec 20',
    );
  });
});

describe('"What customers see" (design 6.3)', () => {
  const now = new Date('2026-12-02T12:30:00Z');

  it("ends with the cart row's own countdown", () => {
    // KBBQ5 ends Thu, Dec 31 at 9 pm: the cart's row reads "Ends in 29 days".
    expect(customerEndsWords(new Date('2027-01-01T02:00:00Z'), now)).toBe('Ends in 29 days');
    expect(customerEndsWords(new Date('2026-12-02T17:30:00Z'), now)).toBe('Ends in 5 h');
    expect(customerEndsWords(null, now)).toBeNull();
    expect(customerEndsWords(new Date('2026-12-01T00:00:00Z'), now)).toBeNull();
  });

  it('names the cuisine in the example cart', () => {
    expect(exampleCartWords({ minSubtotalCents: 2500, cuisines: ['KOREAN'] })).toBe(
      'For example, a cart with $12.50 of Korean dishes.',
    );
    expect(exampleCartWords({ minSubtotalCents: 2500, cuisines: ['KOREAN', 'THAI'] })).toBe(
      'For example, a cart with $12.50 of Korean and Thai dishes.',
    );
    expect(exampleCartWords({ minSubtotalCents: 1500, cuisines: [] })).toBe(
      'For example, a cart with $7.50.',
    );
    expect(exampleCartWords({ minSubtotalCents: 0, cuisines: ['KOREAN'] })).toBeNull();
  });
});

describe('a campaign naming the code (design 6.4, staff acceptance S3)', () => {
  it('quotes its subtitle once, without a second full stop after one it already has', () => {
    expect(
      campaignNamingWords('Korean BBQ weekend', '$5 off Korean dishes. This weekend only.'),
    ).toBe(
      "Korean BBQ weekend shows this code. Its subtitle says '$5 off Korean dishes. This weekend only.' You can update it after saving.",
    );
    expect(campaignNamingWords('Korean BBQ weekend', '$5 off with KBBQ5')).toBe(
      "Korean BBQ weekend shows this code. Its subtitle says '$5 off with KBBQ5'. You can update it after saving.",
    );
    expect(campaignAlertWords('Korean BBQ weekend', 'Hurry!')).toBe(
      "Korean BBQ weekend shows this code. Its subtitle says 'Hurry!' Update it?",
    );
  });
});

describe('when someone else changed it (staff acceptance N6)', () => {
  const NOW = new Date('2026-12-04T22:30:00Z');
  const ZONE = 'America/New_York';

  it('reads "at" for a time today and "on" for another day', () => {
    expect(COUPON_REFUSALS.stale('Robin', new Date('2026-12-04T22:12:00Z'), [], NOW, ZONE)).toBe(
      'Robin changed this coupon at 5:12 pm. Review the change, then save again.',
    );
    expect(COUPON_REFUSALS.stale('Robin', new Date('2026-12-01T19:54:00Z'), [], NOW, ZONE)).toBe(
      'Robin changed this coupon on Tue, Dec 1, 2:54 pm. Review the change, then save again.',
    );
  });
});
