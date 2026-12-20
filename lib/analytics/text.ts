import { RECORDED_CANCEL_LABELS } from '@/server/modules/board/text';
import { formatPrice } from '@/lib/format';
import type { IsoDate } from './sections';
import type { ComparisonKind, PresetOrCustom } from './compare';

/*
 * The overview's words (F16 A217.3, design 0.3, 5, 6): figures in their units, how a figure
 * changed against the earlier period, and the range's names. Store dates are read as calendar
 * days (UTC noon), so the browser's zone never shifts them.
 */

export type FigureKind = 'money' | 'count' | 'share' | 'minutes' | 'rate' | 'duration';

const count = new Intl.NumberFormat('en-US');
const oneDecimal = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** "$4,644.50", "120", "4.8%", "41 min", "2.3", "142 h 30 min". Null reads as a dash. */
export function figureText(value: number | null, kind: FigureKind): string {
  if (value === null) return '–';
  switch (kind) {
    case 'money':
      return formatPrice(value);
    case 'share':
      return `${percentText(value * 100)}%`;
    case 'minutes':
      return `${count.format(Math.round(value))} min`;
    case 'rate':
      return oneDecimal.format(value);
    case 'duration':
      return durationText(value);
    default:
      return count.format(value);
  }
}

/** Whole numbers from 10, one decimal below: "16", "0.7". */
function percentText(percent: number): string {
  const absolute = Math.abs(percent);
  return absolute >= 10 ? count.format(Math.round(percent)) : oneDecimal.format(percent);
}

/** Seconds as "142 h 30 min", "45 min". */
export function durationText(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${count.format(hours)} h` : `${count.format(hours)} h ${rest} min`;
}

export type WasState = 'ok' | 'no-orders' | 'before-figures' | 'off';

/**
 * A217.3: money and counts change by a percentage (whole from 10%, one decimal below), shares
 * by points, minutes by minutes ("2 min slower"); "no change" when equal; up or down always in
 * words, with the earlier value in brackets. A217.4: an earlier period with no orders, or one
 * before the figures, says so instead. Null: nothing to say (compare is off, or no value).
 */
export function changeWords(
  value: number | null,
  was: number | null,
  kind: FigureKind,
  wasState: WasState,
  comparisonName = 'the period before',
): string | null {
  if (wasState === 'off') return null;
  if (wasState === 'before-figures') return null;
  if (wasState === 'no-orders') return `no orders in ${comparisonName} to compare with`;
  if (value === null || was === null) return null;
  const earlier = `(was ${figureText(was, kind)})`;
  if (value === was) return `no change ${earlier}`;
  const direction = value > was ? 'up' : 'down';
  switch (kind) {
    case 'share': {
      const points = Math.abs(value - was) * 100;
      return `${direction} ${oneDecimal.format(points)} ${points === 1 ? 'point' : 'points'} ${earlier}`;
    }
    case 'minutes': {
      const minutes = Math.round(Math.abs(value - was));
      if (minutes === 0) return `no change ${earlier}`;
      return `${minutes} min ${value > was ? 'slower' : 'faster'} ${earlier}`;
    }
    default: {
      if (was === 0) return `${direction} from ${figureText(0, kind)}`;
      const percent = (Math.abs(value - was) / Math.abs(was)) * 100;
      return `${direction} ${percentText(percent)}% ${earlier}`;
    }
  }
}

// ------------------------------------------------------------------ dates

const day = (date: IsoDate) => new Date(`${date}T12:00:00Z`);
const format = (date: IsoDate, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(day(date));

export const monthDay = (date: IsoDate) => format(date, { month: 'short', day: 'numeric' });
export const weekdayMonthDay = (date: IsoDate) =>
  format(date, { weekday: 'short', month: 'short', day: 'numeric' });
const spokenDay = (date: IsoDate) =>
  format(date, { weekday: 'long', month: 'long', day: 'numeric' });
const yearOf = (date: IsoDate) => date.slice(0, 4);

/** "Mon, Jan 4 – Sun, Jan 10, 2027"; one day "Fri, Jan 8, 2027". */
export function longRange(from: IsoDate, to: IsoDate): string {
  if (from === to) return `${weekdayMonthDay(from)}, ${yearOf(from)}`;
  const start =
    yearOf(from) === yearOf(to)
      ? weekdayMonthDay(from)
      : `${weekdayMonthDay(from)}, ${yearOf(from)}`;
  return `${start} – ${weekdayMonthDay(to)}, ${yearOf(to)}`;
}

/** "Mon, Jan 4 – Sun, Jan 10"; one day "Sun, Jan 10". */
export function rangeWithoutYear(from: IsoDate, to: IsoDate): string {
  return from === to ? weekdayMonthDay(from) : `${weekdayMonthDay(from)} – ${weekdayMonthDay(to)}`;
}

/** "Jan 4 – 10", "Dec 28 – Jan 3", for the phone's Dates button. */
export function shortRange(from: IsoDate, to: IsoDate): string {
  if (from === to) return monthDay(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${monthDay(from)} – ${Number(to.slice(8))}`;
  return `${monthDay(from)} – ${monthDay(to)}`;
}

/** "Monday, January 4 to Sunday, January 10, 2027", for the Dates button's name. */
export function spokenRange(from: IsoDate, to: IsoDate): string {
  if (from === to) return `${spokenDay(from)}, ${yearOf(from)}`;
  return `${spokenDay(from)} to ${spokenDay(to)}, ${yearOf(to)}`;
}

export const PRESET_WORDS: Record<PresetOrCustom, string> = {
  yesterday: 'Yesterday',
  'last-7': 'Last 7 days',
  'last-30': 'Last 30 days',
  'this-week': 'This week',
  'last-week': 'Last week',
  'this-month': 'This month',
  'last-month': 'Last month',
  custom: 'Custom',
};

/** What the tables call the earlier period: "Week before", "Day a week before". */
export const COMPARISON_COLUMN: Record<ComparisonKind, string> = {
  weekday: 'Week before',
  week: 'Week before',
  month: 'Month before',
  period: 'Period before',
};

/** "Compared with Mon, Dec 28 – Sun, Jan 3, 2027 · Dates are Boston time." */
export function comparisonLine(comparison: { from: IsoDate; to: IsoDate } | null): string {
  const zone = 'Dates are Boston time.';
  if (!comparison) return `Not compared · ${zone}`;
  return `Compared with ${longRange(comparison.from, comparison.to)} · ${zone}`;
}

/** A chart point's name: "Mon, Jan 4", or "Mon, Dec 28 – Wed, Dec 30 · 3 days" for a part week. */
export function pointLabel(point: { from: IsoDate; to: IsoDate; days: number }): string {
  if (point.from === point.to) return weekdayMonthDay(point.from);
  const range = `${weekdayMonthDay(point.from)} – ${weekdayMonthDay(point.to)}`;
  return point.days === 7 ? range : `${range} · ${point.days} days`;
}

/** A short axis tick: "Jan 4". */
export const tickLabel = (point: { from: IsoDate }) => monthDay(point.from);

/** "foodz-daily-2027-01-04-to-2027-01-10.csv", "-demo" for the demo admin (A231.5). */
export const overviewFileName = (file: string, from: IsoDate, to: IsoDate, demo: boolean) =>
  `foodz-${file}-${from}-to-${to}${demo ? '-demo' : ''}.csv`;

const CANCEL_KIND_WORDS: Record<string, string> = {
  customer: 'The customer cancelled',
  'payment-expired': 'The card payment ran out of time',
  'account-deleted': 'The account was deleted',
  'account-banned': 'The account was banned',
};

/**
 * A cancel reason key in F5's and F8's words (contract §1.3): "Kitchen refused: Kitchen is too
 * busy", "Staff cancelled after pickup: Customer couldn't be reached".
 */
export function cancelReasonWords(key: string): string {
  const fixed = CANCEL_KIND_WORDS[key];
  if (fixed) return fixed;
  const [kind = '', code = 'other'] = key.split(':');
  const words =
    (RECORDED_CANCEL_LABELS as Record<string, string | undefined>)[code] ??
    RECORDED_CANCEL_LABELS.other;
  if (kind === 'kitchen-refused') return `Kitchen refused: ${words}`;
  if (kind === 'staff-after-pickup') return `Staff cancelled after pickup: ${words}`;
  if (kind === 'staff') return `Staff cancelled: ${words}`;
  return words;
}
