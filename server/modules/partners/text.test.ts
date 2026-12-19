import { describe, expect, it } from 'vitest';
import { openState } from '@/server/modules/menu/hours';
import type { OpeningHours, StoreMoment } from '@/server/modules/menu/schema';
import { kitchenOfflineLine, kitchenOnlineLine, offlineNotice } from './text';

const opening = (day: StoreMoment['day'], weekday: StoreMoment['weekday'] = 'thu') => ({
  isOpen: false,
  closesAt: null,
  opensAt: { at: '2026-12-10T16:00:00.000Z', weekday, time: '11:00', day } satisfies StoreMoment,
});

describe("the idle screen's kitchen line (P10.6, P112.4)", () => {
  it('says when an open kitchen closes, as the chip does', () => {
    const open = {
      isOpen: true,
      closesAt: {
        at: '2026-12-04T03:00:00.000Z',
        weekday: 'thu',
        time: '22:00',
        day: 'today',
      } satisfies StoreMoment,
      opensAt: null,
    };
    expect(kitchenOnlineLine(open)).toBe('Foodz Kitchen is open · closes 10 pm');
  });

  it('names today when the kitchen opens later today', () => {
    expect(kitchenOnlineLine(opening('today'))).toBe(
      'Foodz Kitchen is closed. Orders start when it opens at 11 am today.',
    );
  });

  it('names tomorrow after the night closing (finding 33)', () => {
    expect(kitchenOnlineLine(opening('tomorrow'))).toBe(
      'Foodz Kitchen is closed. Orders start when it opens at 11 am tomorrow.',
    );
  });

  it('names the weekday for an opening after tomorrow', () => {
    expect(kitchenOnlineLine(opening('later', 'thu'))).toBe(
      'Foodz Kitchen is closed. Orders start when it opens at 11 am Thursday.',
    );
  });

  it('says only closed when no opening is set', () => {
    expect(kitchenOnlineLine({ isOpen: false, closesAt: null, opensAt: null })).toBe(
      'Foodz Kitchen is closed.',
    );
  });

  it('names the same day as the offline chip', () => {
    for (const day of ['today', 'tomorrow', 'later'] as const) {
      const store = opening(day, 'sat');
      const chipDay = kitchenOfflineLine(store).replace(
        'Foodz Kitchen is closed · opens 11 am ',
        '',
      );
      expect(kitchenOnlineLine(store)).toBe(
        `Foodz Kitchen is closed. Orders start when it opens at 11 am ${chipDay}.`,
      );
    }
  });
});

describe("the idle line's day across the clock changes (store time, America/New_York)", () => {
  const TZ = 'America/New_York';
  const daily = { open: '11:00', close: '22:00' };
  // Open 11 am to 10 pm, closed on Mondays.
  const hours: OpeningHours = {
    mon: null,
    tue: daily,
    wed: daily,
    thu: daily,
    fri: daily,
    sat: daily,
    sun: daily,
  };
  const lineAt = (iso: string) => kitchenOnlineLine(openState(hours, TZ, new Date(iso)));

  it('names the day in the week the clocks go forward (Sun, Mar 14, 2027)', () => {
    // Sat 10:30 pm EST, Sun 10:30 am EDT, Sun 10:30 pm EDT.
    expect(lineAt('2027-03-14T03:30:00Z')).toBe(
      'Foodz Kitchen is closed. Orders start when it opens at 11 am tomorrow.',
    );
    expect(lineAt('2027-03-14T14:30:00Z')).toBe(
      'Foodz Kitchen is closed. Orders start when it opens at 11 am today.',
    );
    expect(lineAt('2027-03-15T02:30:00Z')).toBe(
      'Foodz Kitchen is closed. Orders start when it opens at 11 am Tuesday.',
    );
  });

  it('names the day in the week the clocks go back (Sun, Nov 7, 2027)', () => {
    // Sat 10:30 pm EDT, Sun 10:30 am EST, Sun 10:30 pm EST.
    expect(lineAt('2027-11-07T02:30:00Z')).toBe(
      'Foodz Kitchen is closed. Orders start when it opens at 11 am tomorrow.',
    );
    expect(lineAt('2027-11-07T15:30:00Z')).toBe(
      'Foodz Kitchen is closed. Orders start when it opens at 11 am today.',
    );
    expect(lineAt('2027-11-08T03:30:00Z')).toBe(
      'Foodz Kitchen is closed. Orders start when it opens at 11 am Tuesday.',
    );
  });
});

describe('the offline notices (F6 design 6.6, F7 P25.2)', () => {
  it('explains the missed-offers offline step', () => {
    expect(offlineNotice('missed-offers', '2026-11-21T00:42:00Z', 'America/New_York')).toEqual({
      words:
        "We took you offline because you missed 3 offers in a row. Go online when you're ready for orders.",
      ifDisconnected: null,
    });
  });

  it('keeps the two no-location sentences', () => {
    expect(offlineNotice('no-location', '2026-11-21T00:42:00Z', 'America/New_York')).toEqual({
      words: "You went offline at 7:42 pm because we hadn't had your location for 10 minutes.",
      ifDisconnected: 'You went offline at 7:42 pm because we lost your connection for 10 minutes.',
    });
  });
});
