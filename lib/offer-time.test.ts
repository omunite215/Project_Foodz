import { describe, expect, it } from 'vitest';
import {
  barEndedWords,
  codeEndedWords,
  dishOfferEndedWords,
  endedWhenWords,
  hasEnded,
  offerRowEndedWords,
} from './offer-time';

const ZONE = 'America/New_York';
const at = (iso: string) => Date.parse(iso);

describe('an offer that ended, in the store time', () => {
  // Fri, Dec 4, 2026, 9:00 pm EST is 02:00 UTC on Dec 5.
  const nine = '2026-12-05T02:00:00.000Z';

  it('names the time on the same store day', () => {
    expect(endedWhenWords(nine, ZONE, at('2026-12-05T02:00:30.000Z'))).toBe('at 9:00 pm');
    expect(codeEndedWords('KBBQ5', nine, ZONE, at('2026-12-05T02:01:00.000Z'))).toBe(
      "KBBQ5 ended at 9:00 pm, so it can't be used any more.",
    );
    expect(barEndedWords('Thai Friday flash', nine, ZONE, at('2026-12-05T02:00:00.000Z'))).toBe(
      'Thai Friday flash ended at 9:00 pm.',
    );
    expect(dishOfferEndedWords('KBBQ5', nine, ZONE, at('2026-12-05T03:00:00.000Z'))).toBe(
      'KBBQ5 ended at 9:00 pm.',
    );
    expect(offerRowEndedWords(nine, ZONE, at('2026-12-05T03:00:00.000Z'))).toBe('Ended at 9:00 pm');
  });

  it('names the day when read on a later store day', () => {
    // Sun, Dec 6, 9:00 pm, read on Mon, Dec 7.
    expect(
      codeEndedWords('KBBQ5', '2026-12-07T02:00:00.000Z', ZONE, at('2026-12-07T15:00:00.000Z')),
    ).toBe("KBBQ5 ended on Sunday, December 6 at 9:00 pm, so it can't be used any more.");
  });

  it('says midnight for a 12:00 am end', () => {
    // 12:00 am Mon, Dec 7 EST is 05:00 UTC.
    expect(endedWhenWords('2026-12-07T05:00:00.000Z', ZONE, at('2026-12-07T05:10:00.000Z'))).toBe(
      'at midnight',
    );
  });

  it('adds the zone in the hour that happens twice', () => {
    // Sun, Nov 7, 2027: 1:30 am EST (the second 1:30) is 06:30 UTC.
    expect(endedWhenWords('2027-11-07T06:30:00.000Z', ZONE, at('2027-11-07T07:00:00.000Z'))).toBe(
      'at 1:30 am EST',
    );
    // The first 1:30 am (EDT) is 05:30 UTC.
    expect(endedWhenWords('2027-11-07T05:30:00.000Z', ZONE, at('2027-11-07T07:00:00.000Z'))).toBe(
      'at 1:30 am EDT',
    );
  });

  it('knows when an offer has ended', () => {
    expect(hasEnded(nine, at(nine))).toBe(true);
    expect(hasEnded(nine, at(nine) - 1)).toBe(false);
    expect(hasEnded(null, at(nine))).toBe(false);
    expect(hasEnded('not a date', at(nine))).toBe(false);
  });
});
