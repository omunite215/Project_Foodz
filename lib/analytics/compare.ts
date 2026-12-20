import { resolveStoreTime, toStoreWall } from '@/lib/store-time';
import { addDays, daysIn, type IsoDate, mondayOf, weekdayIndex } from './sections';

/*
 * The range presets and the earlier period each range is compared with (F16 A216, A217, U9,
 * U10; contract §4.2). Shared by the Dates panel, which shows the comparison before Apply, and
 * by the server, which reads it, so both always name the same days. Dates are store dates:
 * calendar days in Boston, so a 23- or 25-hour day is still one day here.
 */

export const PRESETS = [
  'yesterday',
  'last-7',
  'last-30',
  'this-week',
  'last-week',
  'this-month',
  'last-month',
] as const;
export type Preset = (typeof PRESETS)[number];
export type PresetOrCustom = Preset | 'custom';

export const DEFAULT_PRESET: Preset = 'last-7';

const firstOfMonth = (date: IsoDate): IsoDate => `${date.slice(0, 7)}-01`;
function lastOfMonth(date: IsoDate): IsoDate {
  const [year = 1970, month = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/**
 * A216.1's presets for a store date. "Last 7 days" is the default: the 7 closed days ending
 * yesterday. "This week" and "This month" run to today, so they include today so far.
 */
export function presetRange(preset: Preset, today: IsoDate): { from: IsoDate; to: IsoDate } {
  const yesterday = addDays(today, -1);
  switch (preset) {
    case 'yesterday':
      return { from: yesterday, to: yesterday };
    case 'last-30':
      return { from: addDays(today, -30), to: yesterday };
    case 'this-week':
      return { from: mondayOf(today), to: today };
    case 'last-week': {
      const monday = addDays(mondayOf(today), -7);
      return { from: monday, to: addDays(monday, 6) };
    }
    case 'this-month':
      return { from: firstOfMonth(today), to: today };
    case 'last-month': {
      const end = addDays(firstOfMonth(today), -1);
      return { from: firstOfMonth(end), to: end };
    }
    default:
      return { from: addDays(today, -7), to: yesterday };
  }
}

/** Which preset a range is, for the Dates button; "Last 7 days" wins over "Last week". */
export function presetOf(range: { from: IsoDate; to: IsoDate }, today: IsoDate): PresetOrCustom {
  for (const preset of PRESETS) {
    const dates = presetRange(preset, today);
    if (dates.from === range.from && dates.to === range.to) return preset;
  }
  return 'custom';
}

export type ComparisonKind = 'weekday' | 'week' | 'month' | 'period';

export interface ComparisonRange {
  from: IsoDate;
  to: IsoDate;
  kind: ComparisonKind;
}

/**
 * A217.1: one day against the same weekday a week earlier; a range starting on a Monday inside
 * one week against the same weekdays of the week before; one starting on the 1st inside one
 * month against the same dates of the month before, stopping at its last day ("Feb 1–28");
 * anything else against the N days just before.
 */
export function comparisonOf(range: { from: IsoDate; to: IsoDate }): ComparisonRange {
  const days = daysIn(range.from, range.to);
  if (days === 1) {
    return { from: addDays(range.from, -7), to: addDays(range.to, -7), kind: 'weekday' };
  }
  if (weekdayIndex(range.from) === 0 && days <= 7) {
    return { from: addDays(range.from, -7), to: addDays(range.to, -7), kind: 'week' };
  }
  if (range.from.endsWith('-01') && range.to.slice(0, 7) === range.from.slice(0, 7)) {
    const from = firstOfMonth(addDays(range.from, -1));
    const last = lastOfMonth(from);
    const sameDay = `${from.slice(0, 7)}-${range.to.slice(8)}`;
    return { from, to: sameDay > last ? last : sameDay, kind: 'month' };
  }
  return { from: addDays(range.from, -days), to: addDays(range.from, -1), kind: 'period' };
}

/** The store's date at an instant: "today" for the page and the server alike. */
export function storeDateAt(at: Date, zone: string): IsoDate {
  return toStoreWall(at, zone).date;
}

/** A store day's real length in hours: 25 on Sun, Nov 1, 2026, 23 on Sun, Mar 14, 2027. */
export function storeDayHours(date: IsoDate, zone: string): number {
  const start = resolveStoreTime(date, '00:00', zone);
  const end = resolveStoreTime(addDays(date, 1), '00:00', zone);
  if (!start.ok || !end.ok) return 24;
  return (end.at.getTime() - start.at.getTime()) / 3_600_000;
}
