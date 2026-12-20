import { plural } from '@/lib/format';
import { clockChangesBetween, toStoreWall } from '@/lib/store-time';

/*
 * Dates and clocks in F12's words, always in the store's zone: "6:00 pm", "Fri, Dec 4",
 * "Sun, Jan 3, 2027, 5:30 pm" (the year only when it isn't the current one), "1:30 am EST" on
 * a day the clocks change.
 */

const format = (at: Date, zone: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: zone, ...options }).format(at);

const yearOf = (at: Date, zone: string) => format(at, zone, { year: 'numeric' });

/**
 * The minute an instant falls in. Fields and words show minutes, so lengths and comparisons are
 * made at that precision: a start made "Now" carries seconds that no one can see.
 */
export const toMinute = (at: Date) => new Date(Math.floor(at.getTime() / 60_000) * 60_000);

/** "6:00 pm" */
export function clockWords(at: Date, zone: string): string {
  return format(at, zone, { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
}

/** Whether the store's clocks change on the store date of `at`. */
export function clockChangeDay(at: Date, zone: string): boolean {
  const { date } = toStoreWall(at, zone);
  const day = Date.parse(`${date}T00:00:00Z`);
  // Store midnight is within a day of UTC midnight; look a little wider and match the date.
  return clockChangesBetween(
    new Date(day - 14 * 3_600_000),
    new Date(day + 38 * 3_600_000),
    zone,
  ).some((change) => change.date === date);
}

/** "6:00 pm", or "1:30 am EST" on a clock-change day (Z5.6). */
export function clockZoneWords(at: Date, zone: string): string {
  const clock = clockWords(at, zone);
  return clockChangeDay(at, zone) ? `${clock} ${toStoreWall(at, zone).abbr}` : clock;
}

/** "Fri, Dec 4", or "Sun, Jan 3, 2027" in another year than `now`. */
export function dayWords(at: Date, zone: string, now: Date): string {
  const sameYear = yearOf(at, zone) === yearOf(now, zone);
  return format(at, zone, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** "Friday, December 4" (a customer's sentence). */
export function longDayWords(at: Date, zone: string): string {
  return format(at, zone, { weekday: 'long', month: 'long', day: 'numeric' });
}

/** "December 4" / "November 1". */
export function monthDayWords(at: Date, zone: string): string {
  return format(at, zone, { month: 'long', day: 'numeric' });
}

/** "Fri, Dec 4, 6:00 pm" / "Sun, Jan 3, 2027, 5:30 pm". */
export function dateTimeWords(at: Date, zone: string, now: Date): string {
  return `${dayWords(at, zone, now)}, ${clockZoneWords(at, zone)}`;
}

/** "Fri, Dec 4, 2026, 6:00 pm": with the year always (the schedule summary). */
export function fullDateTimeWords(at: Date, zone: string): string {
  const day = format(at, zone, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return `${day}, ${clockZoneWords(at, zone)}`;
}

export const sameStoreDay = (a: Date, b: Date, zone: string) =>
  toStoreWall(a, zone).date === toStoreWall(b, zone).date;

/** A list's time: "11:10 am" today, "Mon, Nov 30, 11:10 am" on any other day (design 0). */
export function listWhenWords(at: Date, zone: string, now: Date): string {
  return sameStoreDay(at, now, zone) ? clockZoneWords(at, zone) : dateTimeWords(at, zone, now);
}

/** "today 6:00 pm", "tomorrow 9:00 am", or the date and time. */
export function whenWords(at: Date, zone: string, now: Date): string {
  if (sameStoreDay(at, now, zone)) return `today ${clockZoneWords(at, zone)}`;
  if (sameStoreDay(at, new Date(now.getTime() + 86_400_000), zone)) {
    return `tomorrow ${clockZoneWords(at, zone)}`;
  }
  return dateTimeWords(at, zone, now);
}

/** "Fri, Dec 4, 6:00 pm to 9:00 pm" / "Sat, Dec 12, 6:00 pm to Sun, Dec 13, 9:00 pm". */
export function windowWords(from: Date, to: Date, zone: string, now: Date): string {
  const start = dateTimeWords(from, zone, now);
  const end = sameStoreDay(from, to, zone)
    ? clockZoneWords(to, zone)
    : dateTimeWords(to, zone, now);
  return `${start} to ${end}`;
}

/** "3 hours", "23 hours", "2 days and 10 hours", "45 minutes". */
export function durationWords(hours: number): string {
  const minutes = Math.round(hours * 60);
  if (minutes < 60) return plural(minutes, 'minute');
  const wholeHours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (wholeHours < 48) {
    return rest === 0
      ? plural(wholeHours, 'hour')
      : `${plural(wholeHours, 'hour')} and ${plural(rest, 'minute')}`;
  }
  const days = Math.floor(wholeHours / 24);
  const leftHours = wholeHours % 24;
  return leftHours === 0
    ? plural(days, 'day')
    : `${plural(days, 'day')} and ${plural(leftHours, 'hour')}`;
}

/**
 * "in 30 min", "in 5 h", "in 30 days", with the spoken "in 30 minutes" (design 0, the storefront
 * countdown's rule): minutes under an hour rounded up but never 60, hours under a day rounded down,
 * whole days after that. Status words count from the server's clock.
 */
export function relativeWords(ms: number): { words: string; spoken: string } {
  if (ms < 3_600_000) {
    const minutes = Math.min(59, Math.max(1, Math.ceil(ms / 60_000)));
    return { words: `in ${minutes} min`, spoken: `in ${plural(minutes, 'minute')}` };
  }
  if (ms < 86_400_000) {
    const hours = Math.floor(ms / 3_600_000);
    return { words: `in ${hours} h`, spoken: `in ${plural(hours, 'hour')}` };
  }
  const days = `in ${plural(Math.floor(ms / 86_400_000), 'day')}`;
  return { words: days, spoken: days };
}

/** "1st", "2nd", "3rd", "6th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}

/** The demo admin sees "T•••" for another staff member (F2's mask). */
export const maskName = (name: string) => `${name.trim().charAt(0)}•••`;
