import { describe, expect, it } from 'vitest';
import { CLOSED_BARS_MAX, closeBar, isBarClosed, parseClosedBars } from './closed-bars';

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;

describe('parseClosedBars', () => {
  it('keeps only well-formed ids, once each, in order', () => {
    expect(parseClosedBars(`${id(1)},junk,${id(2)},${id(1)},<script>`)).toEqual([id(1), id(2)]);
    expect(parseClosedBars('')).toEqual([]);
    expect(parseClosedBars(undefined)).toEqual([]);
  });

  it('reads at most the newest 20', () => {
    const many = Array.from({ length: 25 }, (_, n) => id(n)).join(',');
    const parsed = parseClosedBars(many);
    expect(parsed).toHaveLength(CLOSED_BARS_MAX);
    expect(parsed[0]).toBe(id(5));
  });
});

describe('closeBar', () => {
  it('adds the id last and keeps the cookie under 800 bytes', () => {
    let value = '';
    for (let n = 0; n < 30; n++) value = closeBar(value, id(n));
    expect(value.length).toBeLessThanOrEqual(800);
    expect(parseClosedBars(value).at(-1)).toBe(id(29));
    expect(isBarClosed(value, id(29))).toBe(true);
    expect(isBarClosed(value, id(0))).toBe(false);
  });

  it('ignores an id that is not one', () => {
    expect(closeBar(id(1), 'nope')).toBe(id(1));
  });
});
