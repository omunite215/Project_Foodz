import { describe, expect, it } from 'vitest';
import {
  cartsGetWords,
  couponStatusWords,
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
