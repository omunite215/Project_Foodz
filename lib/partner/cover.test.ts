import { describe, expect, it } from 'vitest';
import { COVER_AFTER_DELIVERED_MS, coverDelayMs, kitchenCall } from './cover';

describe('the signed-out covers (F11 design 7.1, 7.2)', () => {
  it('writes the kitchen phone as the money line does, with a dialable link (N2)', () => {
    expect(kitchenCall('+16175550142')).toEqual({
      display: '(617) 555-0142',
      tel: '+16175550142',
    });
    expect(kitchenCall('+1 617 555 0142')).toEqual({
      display: '(617) 555-0142',
      tel: '+16175550142',
    });
    expect(kitchenCall(null)).toEqual({ display: '(617) 555-0142', tel: '+16175550142' });
  });

  it('follows the delivered body 3 s after it showed, not 3 s after the ban (N4)', () => {
    const now = 1_000_000;
    expect(COVER_AFTER_DELIVERED_MS).toBe(3_000);
    expect(coverDelayMs(now - 500, now)).toBe(2_500);
    expect(coverDelayMs(now - 4_000, now)).toBe(0);
    expect(coverDelayMs(undefined, now)).toBe(3_000);
  });
});
