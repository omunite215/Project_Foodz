import { describe, expect, it } from 'vitest';
import { numbersIn, shown, SUPPRESSED, suppressSet, tooFewOrders } from './suppress';

describe('small counts (contract §5.3)', () => {
  it('hides a figure from 0, 1 or 4 orders and shows one from 5', () => {
    expect(tooFewOrders(0, false)).toBe(true);
    expect(tooFewOrders(1, false)).toBe(true);
    expect(tooFewOrders(4, false)).toBe(true);
    expect(tooFewOrders(5, false)).toBe(false);
    expect(shown(4, 4, false)).toEqual(SUPPRESSED);
    expect(shown(12, 5, false)).toBe(12);
  });

  it('never hides anything from a role with exact counts', () => {
    expect(tooFewOrders(0, true)).toBe(false);
    expect(shown(1, 1, true)).toBe(1);
    expect(suppressSet([1, 2, 30], [0, 1, 2], true)).toEqual({
      hidden: new Set(),
      sumHidden: false,
    });
  });

  it('hides the next smallest covered row when the sum covers one hidden row', () => {
    // Rows 10..13 are "every other dish": one of them (index 2) is hidden.
    const orders = [40, 30, 3, 9, 12];
    const result = suppressSet(orders, [2, 3, 4], false);
    expect([...result.hidden].toSorted((a, b) => a - b)).toEqual([2, 3]);
    expect(result.sumHidden).toBe(false);
  });

  it('hides the sum itself when the hidden row is the only one it covers', () => {
    const result = suppressSet([40, 30, 2], [2], false);
    expect([...result.hidden]).toEqual([2]);
    expect(result.sumHidden).toBe(true);
  });

  it('leaves the sum alone when it covers two or more hidden rows, or none', () => {
    expect(suppressSet([40, 1, 2, 9], [1, 2, 3], false)).toEqual({
      hidden: new Set([1, 2]),
      sumHidden: false,
    });
    expect(suppressSet([40, 6, 9], [1, 2], false)).toEqual({
      hidden: new Set(),
      sumHidden: false,
    });
  });

  it('walks every number in a payload', () => {
    expect(numbersIn({ a: 1, b: [{ c: 2 }, 'x'], d: { suppressed: true } })).toEqual([
      { path: '$.a', value: 1 },
      { path: '$.b[0].c', value: 2 },
    ]);
  });
});
