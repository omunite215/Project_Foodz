import type { Route } from 'next';
import { type CategorySlug, isCategorySlug } from '@/server/modules/audit/catalog';

/*
 * F18 §1.3: the audit view and its address. The address holds categories, a person (an account
 * id, `anonymous` or `system`), the side, dates (a preset or store dates), a search by id
 * (`order.<uuid>`, `case.<uuid>`, `entry.<number>`) and the page cursor. Never an email, a
 * network address or a search's text. Anything it doesn't know is dropped and named, never an
 * error.
 */

export const DATE_PRESETS = ['today', 'yesterday', '7d', '30d'] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];
const isDatePreset = (value: string): value is DatePreset =>
  (DATE_PRESETS as readonly string[]).includes(value);

export const DATE_PRESET_LABELS: Record<DatePreset, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
};

export type AuditPerson =
  | { kind: 'account'; id: string }
  | { kind: 'anonymous' }
  | { kind: 'system' };
export type AuditSide = 'either' | 'by' | 'about';
export type AuditSearch =
  | { kind: 'order'; orderId: string }
  | { kind: 'case'; caseId: string }
  | { kind: 'entry'; entryId: string };

export interface AuditView {
  categories: CategorySlug[];
  person: AuditPerson | null;
  side: AuditSide;
  dates: { preset: DatePreset } | { from: string; to: string };
  search: AuditSearch | null;
}

export const DEFAULT_VIEW: AuditView = {
  categories: [],
  person: null,
  side: 'either',
  dates: { preset: '7d' },
  search: null,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STORE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ENTRY = /^\d{1,12}$/;

type Params = Record<string, string | string[] | undefined>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export function parseAuditView(params: Params): {
  view: AuditView;
  before: string | null;
  dropped: string[];
} {
  const dropped: string[] = [];
  const view: AuditView = { ...DEFAULT_VIEW, categories: [] };

  const category = first(params.category);
  if (category) {
    for (const slug of category.split(',')) {
      if (isCategorySlug(slug)) {
        if (!view.categories.includes(slug)) view.categories.push(slug);
      } else if (!dropped.includes('category')) dropped.push('category');
    }
  }

  const person = first(params.person);
  if (person) {
    if (person === 'anonymous' || person === 'system') view.person = { kind: person };
    else if (UUID.test(person)) view.person = { kind: 'account', id: person };
    else dropped.push('person');
  }

  const side = first(params.side);
  if (side) {
    if (
      view.person?.kind === 'account' &&
      (side === 'by' || side === 'about' || side === 'either')
    ) {
      view.side = side;
    } else dropped.push('side');
  }

  const dates = first(params.dates);
  const from = first(params.from);
  const to = first(params.to);
  if (from || to) {
    if (from && to && STORE_DATE.test(from) && STORE_DATE.test(to) && from <= to) {
      view.dates = { from, to };
    } else dropped.push('dates');
  } else if (dates) {
    if (isDatePreset(dates)) view.dates = { preset: dates };
    else dropped.push('dates');
  }

  const search = first(params.search);
  if (search) {
    const [kind, value = ''] = search.split('.', 2);
    if (kind === 'order' && UUID.test(value)) view.search = { kind: 'order', orderId: value };
    else if (kind === 'case' && UUID.test(value)) view.search = { kind: 'case', caseId: value };
    else if (kind === 'entry' && ENTRY.test(value)) view.search = { kind: 'entry', entryId: value };
    else dropped.push('search');
  }

  const rawBefore = first(params.before);
  const before = rawBefore && /^\d{13}_\d{1,19}$/.test(rawBefore) ? rawBefore : null;
  if (rawBefore && !before) dropped.push('before');

  return { view, before, dropped };
}

export const AUDIT_PATH: Route = '/admin/audit';

/** The address of a view (and a page), with only what differs from the defaults. */
export function auditHref(view: AuditView, before?: string | null): Route {
  const query = new URLSearchParams();
  if (view.categories.length > 0) query.set('category', view.categories.join(','));
  if (view.person)
    query.set('person', view.person.kind === 'account' ? view.person.id : view.person.kind);
  if (view.person?.kind === 'account' && view.side !== 'either') query.set('side', view.side);
  if ('preset' in view.dates) {
    if (view.dates.preset !== '7d') query.set('dates', view.dates.preset);
  } else {
    query.set('from', view.dates.from);
    query.set('to', view.dates.to);
  }
  if (view.search) {
    const value =
      view.search.kind === 'order'
        ? view.search.orderId
        : view.search.kind === 'case'
          ? view.search.caseId
          : view.search.entryId;
    query.set('search', `${view.search.kind}.${value}`);
  }
  if (before) query.set('before', before);
  const text = query.toString();
  return text ? `${AUDIT_PATH}?${text}` : AUDIT_PATH;
}

export const isDefaultView = (view: AuditView) => auditHref(view) === AUDIT_PATH;
