import { describe, expect, it } from 'vitest';
import { listWhenWords, relativeWords } from './words';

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

describe('relative words (design 0, the storefront countdown rule)', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it('shows minutes rounded up under an hour, hours rounded down under a day, then days', () => {
    expect(relativeWords(16 * MIN + 5_000)).toEqual({
      words: 'in 17 min',
      spoken: 'in 17 minutes',
    });
    expect(relativeWords(59 * MIN + 30_000)).toEqual({
      words: 'in 59 min',
      spoken: 'in 59 minutes',
    });
    expect(relativeWords(1_000)).toEqual({ words: 'in 1 min', spoken: 'in 1 minute' });
    expect(relativeWords(5 * HOUR + 59 * MIN)).toEqual({ words: 'in 5 h', spoken: 'in 5 hours' });
    expect(relativeWords(23 * HOUR + 59 * MIN)).toEqual({
      words: 'in 23 h',
      spoken: 'in 23 hours',
    });
    expect(relativeWords(HOUR)).toEqual({ words: 'in 1 h', spoken: 'in 1 hour' });
    expect(relativeWords(DAY + 20 * HOUR)).toEqual({ words: 'in 1 day', spoken: 'in 1 day' });
  });

  it('counts days as the storefront does: Thu, Dec 31, 5:13 am from Tue, Dec 1, 2:36 pm', () => {
    const left = Date.parse('2026-12-31T10:13:00Z') - Date.parse('2026-12-01T19:36:00Z');
    expect(relativeWords(left).words).toBe('in 29 days');
  });
});
