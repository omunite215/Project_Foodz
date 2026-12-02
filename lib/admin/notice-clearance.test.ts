import { describe, expect, it } from 'vitest';
import { scrollToClear } from './notice-clearance';

// A 1440 x 900 window: the notice stack sits bottom-right, 400 px wide, 24 px from the edges.
const STACK = { top: 790, bottom: 876, left: 1016, right: 1416 };

describe('scrollToClear', () => {
  it('scrolls a row the stack covers up until it sits above the stack', () => {
    const row = { top: 760, bottom: 830, left: 72, right: 1368 };
    // Its bottom ends 16 px above the stack's top.
    expect(scrollToClear(row, STACK)).toBe(830 - (790 - 16));
  });

  it('leaves a row that is already clear where it is', () => {
    expect(scrollToClear({ top: 300, bottom: 370, left: 72, right: 1368 }, STACK)).toBe(0);
    // Below the stack's end (scrolled past), or beside it: not covered either.
    expect(scrollToClear({ top: 880, bottom: 950, left: 72, right: 1368 }, STACK)).toBe(0);
    expect(scrollToClear({ top: 760, bottom: 830, left: 72, right: 900 }, STACK)).toBe(0);
  });

  it('never scrolls the row up under the top bar', () => {
    // A tall card at 375 whose top is near the bar: scroll only as far as the bar allows.
    const card = { top: 140, bottom: 700, left: 16, right: 359 };
    const phoneStack = { top: 626, bottom: 796, left: 16, right: 359 };
    expect(scrollToClear(card, phoneStack, { topInset: 64 })).toBe(140 - 64);
  });

  it('gives nothing back for an empty stack', () => {
    expect(
      scrollToClear(
        { top: 760, bottom: 830, left: 72, right: 1368 },
        { top: 0, bottom: 0, left: 0, right: 0 },
      ),
    ).toBe(0);
  });
});
