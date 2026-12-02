import { describe, expect, it } from 'vitest';
import { listWhenWords } from './words';

const ZONE = 'America/New_York';
const at = (iso: string) => new Date(iso);
// Tue, Dec 1, 2026, 2:36 pm in Boston.
const NOW = at('2026-12-01T19:36:00Z');

describe('list times (design 0)', () => {
  it('gives the time alone today, and the day with it on any other day', () => {
    expect(listWhenWords(at('2026-12-01T16:10:00Z'), ZONE, NOW)).toBe('11:10 am');
    expect(listWhenWords(at('2026-11-30T16:10:00Z'), ZONE, NOW)).toBe('Mon, Nov 30, 11:10 am');
    expect(listWhenWords(at('2027-01-03T22:30:00Z'), ZONE, NOW)).toBe('Sun, Jan 3, 2027, 5:30 pm');
  });
});
