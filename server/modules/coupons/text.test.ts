import { describe, expect, it } from 'vitest';
import { lockWords } from './text';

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
