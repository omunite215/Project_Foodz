import { describe, expect, it } from 'vitest';
import { parsePriceInput, PRICE_INPUT_WORDS, priceInputOf } from './price-input';

describe('parsePriceInput', () => {
  it.each([
    ['13.99', 1399],
    ['$13.99', 1399],
    ['13', 1300],
    [' 13.9 ', 1390],
    ['0.50', 50],
    ['.5', 50],
    ['19.99', 1999],
    ['200', 20_000],
    ['200.00', 20_000],
    ['$ 8.99', 899],
    ['1.10', 110],
  ])('%j → %s cents', (raw, cents) => {
    expect(parsePriceInput(raw)).toEqual({ ok: true, cents });
  });

  it('counts in whole cents without float rounding', () => {
    // 4.35 * 100 is 434.99999999999994 in floating point.
    expect(parsePriceInput('4.35')).toEqual({ ok: true, cents: 435 });
    expect(parsePriceInput('1.15')).toEqual({ ok: true, cents: 115 });
  });

  it.each([
    ['13.999'],
    ['0'],
    ['0.49'],
    ['-1'],
    ['200.01'],
    ['1e3'],
    ['13,99'],
    [''],
    ['   '],
    ['abc'],
    ['$$13'],
    ['13.'],
    ['1 3'],
    ['+13'],
    ['0x10'],
    ['１３'],
  ])('refuses %j with the words', (raw) => {
    expect(parsePriceInput(raw)).toEqual({ ok: false, words: PRICE_INPUT_WORDS });
  });
});

describe('priceInputOf', () => {
  it.each([
    [1399, '13.99'],
    [1300, '13.00'],
    [50, '0.50'],
    [20_000, '200.00'],
    [5, '0.05'],
  ])('%i → %j', (cents, text) => {
    expect(priceInputOf(cents)).toBe(text);
  });

  it('reads back what it writes', () => {
    for (const cents of [50, 99, 1001, 1399, 19_999, 20_000]) {
      expect(parsePriceInput(priceInputOf(cents))).toEqual({ ok: true, cents });
    }
  });
});
