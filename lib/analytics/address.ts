import { DEFAULT_PRESET, presetRange } from './compare';
import { type IsoDate, type RangeRefusal, resolveRange } from './sections';

/*
 * The overview's range in the address (F16 A217.4): `?from=&to=&compare=none`. No dates means
 * the default preset; dates the rules refuse are kept, so the page can say what was wrong.
 */

export interface OverviewQuery {
  from: IsoDate;
  to: IsoDate;
  compare: 'previous' | 'none';
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export function overviewQueryOf(
  search: Record<string, string | string[] | undefined>,
  today: IsoDate,
): { query: OverviewQuery; refusal: RangeRefusal | null } {
  const compare = first(search.compare) === 'none' ? 'none' : 'previous';
  const from = first(search.from);
  const to = first(search.to);
  if (from === undefined && to === undefined) {
    return { query: { ...presetRange(DEFAULT_PRESET, today), compare }, refusal: null };
  }
  const asked = { from: from ?? '', to: to ?? '' };
  const resolved = resolveRange(asked, null, today);
  return { query: { ...asked, compare }, refusal: resolved.ok ? null : resolved.refusal };
}

export function overviewHref(query: OverviewQuery): string {
  const params = new URLSearchParams({ from: query.from, to: query.to });
  if (query.compare === 'none') params.set('compare', 'none');
  return `/admin/overview?${params.toString()}`;
}

export function refusalWords(refusal: RangeRefusal): string {
  switch (refusal.code) {
    case 'RANGE_TOO_LONG':
      return `Choose ${refusal.maxDays} days or fewer.`;
    case 'RANGE_BEFORE_FIGURES':
      return 'There are no figures before the first order. Choose later dates.';
    default:
      return 'Those dates can’t be shown. Choose a start on or before the end, and no later than today.';
  }
}
