import { describe, expect, it } from 'vitest';
import { nextWakeIn, offsetFrom } from './server-clock';

describe('the server clock', () => {
  it('measures how far the server is ahead of this device', () => {
    const device = Date.parse('2026-12-04T22:23:00.000Z');
    // The device runs 7 minutes fast: the server is 7 minutes behind it.
    expect(offsetFrom('2026-12-04T22:16:00.000Z', device)).toBe(-7 * 60_000);
    expect(offsetFrom('not a date', device)).toBe(0);
  });

  it('wakes on the next whole minute of server time', () => {
    const now = Date.parse('2026-12-04T22:30:20.000Z');
    expect(nextWakeIn(now, [])).toBe(40_000);
  });

  it('wakes at an offer end that comes before the next minute', () => {
    const now = Date.parse('2026-12-04T22:30:20.000Z');
    const end = Date.parse('2026-12-04T22:30:45.000Z');
    expect(nextWakeIn(now, [end, end + 120_000])).toBe(25_000);
  });

  it('ignores ends already past and never spins', () => {
    const now = Date.parse('2026-12-04T22:30:59.990Z');
    expect(nextWakeIn(now, [now - 1_000])).toBe(50);
  });
});
