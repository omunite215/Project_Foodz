/*
 * Wall clock in the store's zone and UTC instants, both ways, without guessing (F12 §3, Z5).
 * Pure and import-free, so the builder and the server agree on every clock change: a time that
 * doesn't exist answers the gap, a time that happens twice asks which one, and presets add
 * calendar days with the wall clock kept. Built on Intl offsets, never on the machine's zone.
 */

export type Fold = 'first' | 'second';

export type WallTime =
  | { ok: true; at: Date; abbr: string; repeated: boolean }
  | { ok: false; code: 'TIME_DOES_NOT_EXIST'; gapFrom: string; gapTo: string; firstValid: string }
  | {
      ok: false;
      code: 'TIME_AMBIGUOUS';
      first: { at: Date; abbr: string };
      second: { at: Date; abbr: string };
    };

/** A weekday's opening, as the store settings hold it ("18:00" to "02:00" runs past midnight). */
export type DayHoursLike = { open: string; close: string } | null | undefined;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
type WeekdayKey = (typeof WEEKDAYS)[number];

const pad = (value: number) => String(value).padStart(2, '0');

const minutes = (clock: string) => {
  const [h = 0, m = 0] = clock.split(':').map(Number);
  return h * 60 + m;
};

const partFormats = new Map<string, Intl.DateTimeFormat>();
const nameFormats = new Map<string, Intl.DateTimeFormat>();

function partsAt(instant: number, zone: string) {
  let format = partFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    partFormats.set(zone, format);
  }
  const parts = format.formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
    second: part('second'),
  };
}

/** How far the zone's clocks are ahead of UTC at an instant, in minutes. */
function offsetAt(instant: number, zone: string): number {
  const p = partsAt(instant, zone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(instant / 1000) * 1000) / MINUTE_MS);
}

/** "EST", "EDT"; another zone's short name as the platform gives it. */
export function zoneAbbreviation(at: Date, zone: string): string {
  let format = nameFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' });
    nameFormats.set(zone, format);
  }
  return format.formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? zone;
}

function wallMs(date: string, time: string): number | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(time);
  if (!dateMatch || !timeMatch) return null;
  const [, y, m, d] = dateMatch.map(Number);
  const [, hh, mm] = timeMatch.map(Number);
  if (y === undefined || m === undefined || d === undefined) return null;
  if (hh === undefined || mm === undefined || hh > 23 || mm > 59) return null;
  const ms = Date.UTC(y, m - 1, d, hh, mm);
  const check = new Date(ms);
  // 2027-02-30 would roll into March; that isn't a date.
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    return null;
  }
  return ms;
}

const clockOf = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};

/** The instant between `from` and `to` where the zone's offset changes, to the minute. */
function transitionBetween(from: number, to: number, zone: string): number {
  const before = offsetAt(from, zone);
  let lo = from;
  let hi = to;
  while (hi - lo > MINUTE_MS) {
    const mid = lo + Math.floor((hi - lo) / 2 / MINUTE_MS) * MINUTE_MS;
    if (offsetAt(mid, zone) === before) lo = mid;
    else hi = mid;
  }
  return hi;
}

/**
 * The instant a store wall time happens. A time in a gap (clocks went forward) answers the gap;
 * one that happens twice (clocks went back) answers both unless `fold` picks one.
 */
export function resolveStoreTime(date: string, time: string, zone: string, fold?: Fold): WallTime {
  const wall = wallMs(date, time);
  if (wall === null) {
    return { ok: false, code: 'TIME_DOES_NOT_EXIST', gapFrom: time, gapTo: time, firstValid: time };
  }
  const offsets = [
    ...new Set([offsetAt(wall - 12 * HOUR_MS, zone), offsetAt(wall + 12 * HOUR_MS, zone)]),
  ];
  const candidates = offsets
    .map((offset) => wall - offset * MINUTE_MS)
    .filter((instant) => wall - offsetAt(instant, zone) * MINUTE_MS === instant)
    .toSorted((a, b) => a - b);
  const [first, second] = candidates;
  if (first === undefined) {
    const before = offsetAt(wall - 12 * HOUR_MS, zone);
    const after = offsetAt(wall + 12 * HOUR_MS, zone);
    const change = transitionBetween(
      wall - 12 * HOUR_MS - before * MINUTE_MS,
      wall + 12 * HOUR_MS,
      zone,
    );
    const gapFrom = clockOf(change + before * MINUTE_MS);
    const gapTo = clockOf(change + after * MINUTE_MS);
    return { ok: false, code: 'TIME_DOES_NOT_EXIST', gapFrom, gapTo, firstValid: gapTo };
  }
  if (second === undefined) {
    return {
      ok: true,
      at: new Date(first),
      abbr: zoneAbbreviation(new Date(first), zone),
      repeated: false,
    };
  }
  if (fold) {
    const at = new Date(fold === 'first' ? first : second);
    return { ok: true, at, abbr: zoneAbbreviation(at, zone), repeated: true };
  }
  return {
    ok: false,
    code: 'TIME_AMBIGUOUS',
    first: { at: new Date(first), abbr: zoneAbbreviation(new Date(first), zone) },
    second: { at: new Date(second), abbr: zoneAbbreviation(new Date(second), zone) },
  };
}

/** An instant as the store's date and time, with which of a repeated hour it is. */
export function toStoreWall(
  at: Date,
  zone: string,
): { date: string; time: string; fold: Fold | null; abbr: string } {
  const p = partsAt(at.getTime(), zone);
  const date = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  const time = `${pad(p.hour)}:${pad(p.minute)}`;
  const resolved = resolveStoreTime(date, time, zone);
  let fold: Fold | null = null;
  if (!resolved.ok && resolved.code === 'TIME_AMBIGUOUS') {
    const minute = Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS;
    fold = minute === resolved.first.at.getTime() ? 'first' : 'second';
  }
  return { date, time, fold, abbr: zoneAbbreviation(at, zone) };
}

/** The same wall clock `days` calendar days later (Z5.2): a week is 167 hours across spring. */
export function addStoreDays(
  date: string,
  time: string,
  days: number,
  zone: string,
  fold?: Fold,
): WallTime {
  const base = wallMs(date, '00:00');
  if (base === null) return resolveStoreTime(date, time, zone, fold);
  const moved = new Date(base + days * DAY_MS);
  const next = `${moved.getUTCFullYear()}-${pad(moved.getUTCMonth() + 1)}-${pad(moved.getUTCDate())}`;
  return resolveStoreTime(next, time, zone, fold);
}

/** The store's weekday key for a calendar date ("2026-12-04" is a Friday). */
export function weekdayOfDate(date: string): WeekdayKey {
  const base = wallMs(date, '00:00') ?? 0;
  return WEEKDAYS[new Date(base).getUTCDay()] ?? 'sun';
}

/**
 * The closing time on a date from the weekly hours: a close at or before the open is the next
 * day; a closed day answers null ("Foodz is closed on Mon, Dec 7.").
 */
export function closingTimeOn(
  date: string,
  hours: Partial<Record<WeekdayKey, DayHoursLike>>,
  // The zone isn't needed to read a wall-clock rule; kept so callers pass what they resolve with.
  _zone: string,
): { date: string; time: string } | null {
  const day = hours[weekdayOfDate(date)];
  if (!day) return null;
  if (minutes(day.close) <= minutes(day.open)) {
    const base = wallMs(date, '00:00') ?? 0;
    const next = new Date(base + DAY_MS);
    return {
      date: `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`,
      time: day.close,
    };
  }
  return { date, time: day.close };
}

/** Every clock change in [from, to], with its direction and the store date it happens on. */
export function clockChangesBetween(
  from: Date,
  to: Date,
  zone: string,
): { at: Date; direction: 'forward' | 'back'; date: string }[] {
  const changes: { at: Date; direction: 'forward' | 'back'; date: string }[] = [];
  const step = 6 * HOUR_MS;
  let previous = from.getTime();
  let offset = offsetAt(previous, zone);
  for (let t = previous + step; ; t += step) {
    const at = Math.min(t, to.getTime());
    const next = offsetAt(at, zone);
    if (next !== offset) {
      const change = transitionBetween(previous, at, zone);
      if (change <= to.getTime()) {
        const p = partsAt(change, zone);
        changes.push({
          at: new Date(change),
          direction: next > offset ? 'forward' : 'back',
          date: `${p.year}-${pad(p.month)}-${pad(p.day)}`,
        });
      }
      offset = next;
    }
    previous = at;
    if (at >= to.getTime()) break;
  }
  return changes;
}

/** Real elapsed hours between two instants. */
export function hoursBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / HOUR_MS;
}
