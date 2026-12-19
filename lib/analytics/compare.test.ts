import { describe, expect, it } from 'vitest';
import {
  comparisonOf,
  presetOf,
  presetRange,
  PRESETS,
  storeDateAt,
  storeDayHours,
} from './compare';

const ZONE = 'America/New_York';
// T in the story: Mon, Jan 11, 2027.
const TODAY = '2027-01-11';

describe('presetRange (A216.1, A216.2)', () => {
  it('reads every preset from Mon, Jan 11', () => {
    expect(presetRange('yesterday', TODAY)).toEqual({ from: '2027-01-10', to: '2027-01-10' });
    expect(presetRange('last-7', TODAY)).toEqual({ from: '2027-01-04', to: '2027-01-10' });
    expect(presetRange('last-30', TODAY)).toEqual({ from: '2026-12-12', to: '2027-01-10' });
    expect(presetRange('this-week', TODAY)).toEqual({ from: '2027-01-11', to: '2027-01-11' });
    expect(presetRange('last-week', TODAY)).toEqual({ from: '2027-01-04', to: '2027-01-10' });
    expect(presetRange('this-month', TODAY)).toEqual({ from: '2027-01-01', to: '2027-01-11' });
    expect(presetRange('last-month', TODAY)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('never ends after today', () => {
    for (const preset of PRESETS) {
      for (const today of ['2027-01-01', '2027-02-28', '2027-03-14', '2026-11-01']) {
        const { from, to } = presetRange(preset, today);
        expect(to <= today).toBe(true);
        expect(from <= to).toBe(true);
      }
    }
  });

  it('names "Last 7 days" before "Last week" when both read the same dates', () => {
    expect(presetOf({ from: '2027-01-04', to: '2027-01-10' }, TODAY)).toBe('last-7');
    expect(presetOf({ from: '2027-01-02', to: '2027-01-09' }, TODAY)).toBe('custom');
    expect(presetOf({ from: '2026-12-01', to: '2026-12-31' }, TODAY)).toBe('last-month');
  });
});

describe('comparisonOf (A217.1)', () => {
  it('compares one day with the same weekday a week earlier', () => {
    expect(comparisonOf({ from: '2027-01-08', to: '2027-01-08' })).toEqual({
      from: '2027-01-01',
      to: '2027-01-01',
      kind: 'weekday',
    });
  });

  it('compares a 7-day week with the week before', () => {
    expect(comparisonOf({ from: '2027-01-04', to: '2027-01-10' })).toEqual({
      from: '2026-12-28',
      to: '2027-01-03',
      kind: 'week',
    });
    // This week so far: the same weekdays of the week before.
    expect(comparisonOf({ from: '2027-01-11', to: '2027-01-13' })).toEqual({
      from: '2027-01-04',
      to: '2027-01-06',
      kind: 'week',
    });
  });

  it('compares 7 days not starting on a Monday with the 7 days just before', () => {
    expect(comparisonOf({ from: '2027-01-05', to: '2027-01-11' })).toEqual({
      from: '2026-12-29',
      to: '2027-01-04',
      kind: 'period',
    });
  });

  it('compares 30 days with the 30 days just before', () => {
    expect(comparisonOf({ from: '2026-12-12', to: '2027-01-10' })).toEqual({
      from: '2026-11-12',
      to: '2026-12-11',
      kind: 'period',
    });
  });

  it('compares a 31-day month with the month before, stopping at its last day', () => {
    expect(comparisonOf({ from: '2027-03-01', to: '2027-03-31' })).toEqual({
      from: '2027-02-01',
      to: '2027-02-28',
      kind: 'month',
    });
    expect(comparisonOf({ from: '2027-01-01', to: '2027-01-31' })).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
      kind: 'month',
    });
    // This month so far.
    expect(comparisonOf({ from: '2027-01-01', to: '2027-01-11' })).toEqual({
      from: '2026-12-01',
      to: '2026-12-11',
      kind: 'month',
    });
  });

  it('keeps calendar days across the clock changes', () => {
    // Sun, Nov 1, 2026 is 25 hours; the week holding it is still 7 days.
    expect(comparisonOf({ from: '2026-11-02', to: '2026-11-08' })).toEqual({
      from: '2026-10-26',
      to: '2026-11-01',
      kind: 'week',
    });
    expect(comparisonOf({ from: '2027-03-14', to: '2027-03-14' }).from).toBe('2027-03-07');
  });
});

describe('store days', () => {
  it('reads today in Boston, whatever the machine', () => {
    // 12:45 am Tuesday in London is 7:45 pm Monday in Boston (A216.4).
    expect(storeDateAt(new Date('2027-01-12T00:45:00Z'), ZONE)).toBe('2027-01-11');
    expect(storeDateAt(new Date('2027-01-12T05:00:00Z'), ZONE)).toBe('2027-01-12');
  });

  it('knows the 25- and 23-hour days', () => {
    expect(storeDayHours('2026-11-01', ZONE)).toBe(25);
    expect(storeDayHours('2027-03-14', ZONE)).toBe(23);
    expect(storeDayHours('2027-01-11', ZONE)).toBe(24);
  });
});
