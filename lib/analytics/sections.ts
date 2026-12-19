import { can, type Role } from '@/server/auth/roles';

/*
 * The overview's sections, files and ranges (F16 brief §5, contract §4.1, §5.1). Pure and shared
 * by the page and the server, so the page draws exactly the sections the server answers and a
 * range reads the same in the address, on the screen and in every CSV.
 */

export const SECTION_IDS = [
  'sales',
  'orders',
  'payments',
  'refunds',
  'codes',
  'campaigns',
  'dishes',
  'delivery',
  'couriers',
] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export const FILE_IDS = [
  'daily',
  'refunds',
  'codes',
  'campaigns',
  'dishes',
  'delivery',
  'couriers',
] as const;
export type FileId = (typeof FILE_IDS)[number];

export type AnalyticsRead = 'read-sales' | 'read-service' | 'read-campaigns' | 'read-couriers';

export const MAX_RANGE_DAYS = 366;
/** Charts draw one point per day up to this many days, one per week above (U10). */
export const DAY_POINTS_UP_TO = 62;
/** CONTENT_EDITOR never sees a count from fewer orders than this (AN13.2, U16). */
export const SUPPRESS_BELOW = 5;
/** Fewer deliveries than this: no median, the minutes themselves (A225.6). */
export const TOO_FEW_DELIVERIES = 5;

/** The permission each section needs (contract §5.1). */
export const SECTION_PERMISSION: Record<SectionId, AnalyticsRead> = {
  sales: 'read-sales',
  orders: 'read-service',
  payments: 'read-sales',
  refunds: 'read-service',
  codes: 'read-service',
  campaigns: 'read-campaigns',
  dishes: 'read-campaigns',
  delivery: 'read-service',
  couriers: 'read-couriers',
};

/** The read a file needs besides `export`; `daily` takes either money or service. */
export const FILE_PERMISSION: Record<FileId, readonly AnalyticsRead[]> = {
  daily: ['read-sales', 'read-service'],
  refunds: ['read-service'],
  codes: ['read-service'],
  campaigns: ['read-campaigns'],
  dishes: ['read-campaigns'],
  delivery: ['read-service'],
  couriers: ['read-couriers'],
};

export interface OverviewLayout {
  /** "Today so far" (A215): read-service. */
  today: boolean;
  /** The role's sections, in page order (A214.3). */
  sections: SectionId[];
  /** The CSVs the role may download. */
  files: FileId[];
  /** "Only sample and demo orders count in the demo." */
  demo: boolean;
}

const holds = (role: Role, action: AnalyticsRead | 'read' | 'export') =>
  can(role, { analytics: [action] });

export const canReadFile = (role: Role, file: FileId) =>
  holds(role, 'export') && FILE_PERMISSION[file].some((action) => holds(role, action));

/**
 * What a role sees (contract §5.1), from permissions only, never role names, so a change in
 * roles.ts changes the page and the server together. Null: no overview at all.
 */
export function overviewLayoutOf(role: Role, isDemo: boolean): OverviewLayout | null {
  if (!holds(role, 'read')) return null;
  return {
    today: holds(role, 'read-service'),
    sections: SECTION_IDS.filter((section) => holds(role, SECTION_PERMISSION[section])),
    files: FILE_IDS.filter((file) => canReadFile(role, file)),
    demo: isDemo,
  };
}

// ------------------------------------------------------------------ dates

export type IsoDate = string;

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const parse = (date: IsoDate) => Date.parse(`${date}T00:00:00Z`);
const format = (ms: number): IsoDate => new Date(ms).toISOString().slice(0, 10);

/** A real calendar date, "2027-02-30" refused. */
export function isIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const ms = parse(value);
  return Number.isFinite(ms) && format(ms) === value;
}

export const addDays = (date: IsoDate, days: number): IsoDate =>
  format(parse(date) + days * DAY_MS);
/** Inclusive: Jan 4 to Jan 10 is 7 days. */
export const daysIn = (from: IsoDate, to: IsoDate) =>
  Math.round((parse(to) - parse(from)) / DAY_MS) + 1;
/** Monday 0 … Sunday 6. */
export const weekdayIndex = (date: IsoDate) => (new Date(parse(date)).getUTCDay() + 6) % 7;
export const mondayOf = (date: IsoDate): IsoDate => addDays(date, -weekdayIndex(date));

export interface ResolvedRange {
  from: IsoDate;
  to: IsoDate;
  days: number;
  /** The asked-for `from` when it was before the first day with figures (A216.7). */
  clampedFrom: IsoDate | null;
  by: 'day' | 'week';
  includesToday: boolean;
}

export type RangeRefusal =
  | { code: 'RANGE_INVALID' }
  | { code: 'RANGE_TOO_LONG'; maxDays: number }
  | { code: 'RANGE_BEFORE_FIGURES'; firstDay: IsoDate };

/**
 * Contract §4.1's rules, in order: unreadable, reversed or future dates; more than 366 days; a
 * range ending before the first day with figures; one starting before it is clamped. With no
 * figures at all (`firstDay` null) the range stands and every section is empty.
 */
export function resolveRange(
  input: { from: string; to: string },
  firstDay: IsoDate | null,
  today: IsoDate,
): { ok: true; range: ResolvedRange } | { ok: false; refusal: RangeRefusal } {
  const { from, to } = input;
  if (!isIsoDate(from) || !isIsoDate(to) || to < from || to > today) {
    return { ok: false, refusal: { code: 'RANGE_INVALID' } };
  }
  if (daysIn(from, to) > MAX_RANGE_DAYS) {
    return { ok: false, refusal: { code: 'RANGE_TOO_LONG', maxDays: MAX_RANGE_DAYS } };
  }
  if (firstDay && to < firstDay) {
    return { ok: false, refusal: { code: 'RANGE_BEFORE_FIGURES', firstDay } };
  }
  const start = firstDay && from < firstDay ? firstDay : from;
  const days = daysIn(start, to);
  return {
    ok: true,
    range: {
      from: start,
      to,
      days,
      clampedFrom: start === from ? null : from,
      by: days <= DAY_POINTS_UP_TO ? 'day' : 'week',
      includesToday: to === today,
    },
  };
}

export interface PointBounds {
  from: IsoDate;
  to: IsoDate;
  days: number;
}

/**
 * A chart's points (A216.6): one per day, or one per Monday-to-Sunday week with a partial week
 * at either end carrying its own day count.
 */
export function pointsOf(range: { from: IsoDate; to: IsoDate; by: 'day' | 'week' }): PointBounds[] {
  const points: PointBounds[] = [];
  let start = range.from;
  while (start <= range.to) {
    const end =
      range.by === 'day'
        ? start
        : (() => {
            const sunday = addDays(mondayOf(start), 6);
            return sunday < range.to ? sunday : range.to;
          })();
    points.push({ from: start, to: end, days: daysIn(start, end) });
    start = addDays(end, 1);
  }
  return points;
}

/** The index of the point a day falls in. */
export function pointIndexOf(points: readonly PointBounds[], day: IsoDate): number {
  return points.findIndex((point) => day >= point.from && day <= point.to);
}
