import type { Route } from 'next';
import type {
  CaseKind,
  CaseStatus,
  QueueKind,
  QueueTab,
  SupportQueueQuery,
} from '@/server/modules/support/schema';
import { isSitePath } from '../navigation';

/*
 * The staff support screens' words the server doesn't send (F10 design 3.1 to 3.25): tab, kind
 * and filter labels, the queue's address, counts, holder lines and chips. Due words, reasons,
 * case titles' facts and every figure come from the server.
 */

export const SUPPORT_PATH = '/admin/support';

export const TAB_LABELS: Record<QueueTab, string> = {
  open: 'Open',
  mine: 'Mine',
  admin: 'Needs an admin',
  waiting: 'Waiting for the customer',
  hold: 'On hold',
  closed: 'Closed',
};
export const TAB_ORDER: readonly QueueTab[] = [
  'open',
  'mine',
  'admin',
  'waiting',
  'hold',
  'closed',
];

export const KIND_LABELS: Record<QueueKind, string> = {
  refund: 'Refunds',
  'order-help': 'Order help',
  about: 'About couriers',
  from: 'From couriers',
};
export const KIND_ORDER: readonly QueueKind[] = ['refund', 'order-help', 'about', 'from'];

export const WHO_LABELS = { anyone: 'Anyone', me: 'Me', unassigned: 'Unassigned' } as const;

/** One reason at a time (the server filters on one), grouped by kind (design 3.3). */
export const REASON_GROUPS: readonly {
  kind: string;
  reasons: readonly { key: string; label: string }[];
}[] = [
  {
    kind: 'Refunds',
    reasons: [
      { key: 'missing', label: 'Missing' },
      { key: 'wrong', label: 'Wrong dish' },
      { key: 'damaged', label: 'Damaged or spilled' },
      { key: 'cold', label: 'Cold' },
      { key: 'other', label: 'Something else' },
      { key: 'late', label: 'Late' },
      { key: 'never-arrived', label: 'Never arrived' },
    ],
  },
  {
    kind: 'Order help',
    reasons: [{ key: 'cancel', label: 'Ask to cancel' }],
  },
  {
    kind: 'About couriers',
    reasons: [
      { key: 'LATE', label: 'Very late' },
      { key: 'RUDE', label: 'Rude or threatening' },
      { key: 'UNSAFE_DRIVING', label: 'Unsafe driving' },
      { key: 'FOOD_TAMPERED', label: 'Food looked tampered with' },
      { key: 'EXTRA_MONEY', label: 'Asked for extra money' },
      { key: 'OTHER', label: 'Something else' },
    ],
  },
  {
    kind: 'From couriers',
    reasons: [
      { key: 'accident', label: 'Accident' },
      { key: 'unsafe', label: "Doesn't feel safe" },
      { key: 'vehicle', label: 'Vehicle broke down' },
      { key: 'food-not-ready', label: 'Waited too long' },
      { key: 'food-damaged', label: 'Damaged' },
      { key: 'items-missing', label: 'Items missing' },
      { key: 'customer-rude', label: 'Customer was rude' },
      { key: 'cash-not-paid', label: "Customer didn't pay" },
      { key: 'address', label: 'Address' },
    ],
  },
];

export const reasonLabel = (key: string) =>
  REASON_GROUPS.flatMap((group) => group.reasons).find((reason) => reason.key === key)?.label ??
  key;

const oneOf = <T extends string>(value: string | undefined, options: readonly T[], fallback: T) =>
  options.find((option) => option === value) ?? fallback;
const dateOf = (value: string | undefined) =>
  value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;

/** The queue as the address holds it; anything unknown falls back to the default. */
export function queueQueryFromSearch(
  search: URLSearchParams | Record<string, string | string[] | undefined>,
): SupportQueueQuery {
  const get = (key: string) => {
    if (search instanceof URLSearchParams) return search.get(key) ?? undefined;
    const value = search[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const flag = get('flag');
  const page = Number.parseInt(get('page') ?? '1', 10);
  const kind = get('kind');
  const paid = get('paid');
  return {
    tab: oneOf(get('tab'), TAB_ORDER, 'open'),
    kind: KIND_ORDER.find((option) => option === kind),
    who: oneOf(get('who'), ['anyone', 'me', 'unassigned'] as const, 'anyone'),
    reason: get('reason')?.slice(0, 40) || undefined,
    paid: paid === 'cash' || paid === 'card' ? paid : undefined,
    flaggedCustomer: flag === 'customer' || flag === 'both',
    flaggedCourier: flag === 'courier' || flag === 'both',
    from: dateOf(get('from')),
    to: dateOf(get('to')),
    q: (get('q') ?? '').trim().slice(0, 80),
    page: Number.isFinite(page) && page >= 1 ? Math.min(page, 10_000) : 1,
  };
}

/** The queue's address for `query`: only what differs from the default. */
export function queueHref(query: SupportQueueQuery): Route {
  const params = new URLSearchParams();
  if (query.tab !== 'open') params.set('tab', query.tab);
  if (query.kind) params.set('kind', query.kind);
  if (query.who !== 'anyone') params.set('who', query.who);
  if (query.reason) params.set('reason', query.reason);
  if (query.paid) params.set('paid', query.paid);
  const flag =
    query.flaggedCustomer && query.flaggedCourier
      ? 'both'
      : query.flaggedCustomer
        ? 'customer'
        : query.flaggedCourier
          ? 'courier'
          : null;
  if (flag) params.set('flag', flag);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.q) params.set('q', query.q);
  if (query.page > 1) params.set('page', String(query.page));
  const search = params.toString();
  const href = search ? `${SUPPORT_PATH}?${search}` : SUPPORT_PATH;
  return isSitePath(href) ? href : '/admin/support';
}

/** How many filters (the sheet's) are on: "Filters · 2". */
export const filterCount = (query: SupportQueueQuery) =>
  [
    query.reason,
    query.paid,
    query.flaggedCustomer,
    query.flaggedCourier,
    query.from || query.to,
  ].filter(Boolean).length;

export interface ActiveChip {
  key: string;
  label: string;
  /** The query without this filter. */
  without: SupportQueueQuery;
}

/** The chips under the toolbar (design 3.3): one per filter, each removes itself. */
export function activeChips(query: SupportQueueQuery): ActiveChip[] {
  const base = { ...query, page: 1 };
  const chips: ActiveChip[] = [];
  if (query.reason)
    chips.push({
      key: 'reason',
      label: reasonLabel(query.reason),
      without: { ...base, reason: undefined },
    });
  if (query.paid) {
    chips.push({
      key: 'paid',
      label: query.paid === 'cash' ? 'Cash' : 'Card',
      without: { ...base, paid: undefined },
    });
  }
  if (query.flaggedCustomer) {
    chips.push({
      key: 'fc',
      label: 'Flagged customers',
      without: { ...base, flaggedCustomer: false },
    });
  }
  if (query.flaggedCourier) {
    chips.push({
      key: 'fr',
      label: 'Flagged couriers',
      without: { ...base, flaggedCourier: false },
    });
  }
  if (query.from || query.to) {
    const label =
      query.from && query.to
        ? `${query.from} to ${query.to}`
        : query.from
          ? `From ${query.from}`
          : `To ${query.to}`;
    chips.push({ key: 'dates', label, without: { ...base, from: undefined, to: undefined } });
  }
  return chips;
}

export const clearFilters = (query: SupportQueueQuery): SupportQueueQuery => ({
  ...query,
  reason: undefined,
  paid: undefined,
  flaggedCustomer: false,
  flaggedCourier: false,
  from: undefined,
  to: undefined,
  page: 1,
});

/** Announced once after a change (design 3.3): "3 cases", "1 case", "No cases". */
export const caseCountWords = (count: number) =>
  count === 0 ? 'No cases' : count === 1 ? '1 case' : `${count} cases`;

/** "Showing 1–6 of 6". */
export function showingWords(page: number, pageSize: number, total: number): string {
  if (total === 0) return 'No cases';
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return `Showing ${from}–${to} of ${total}`;
}

/** The table's caption (design 3.4). */
export const queueCaption = (tab: QueueTab, total: number) =>
  `${TAB_LABELS[tab]} cases, most urgent first, ${caseCountWords(total).toLowerCase()}`;

/** "Support, 6 cases need action, 1 overdue" (design 3.1). */
export function sidebarSupportName(count: number, overdue: number): string {
  if (count === 0) return 'Support';
  const cases = `${count} case${count === 1 ? '' : 's'} need${count === 1 ? 's' : ''} action`;
  return `Support, ${cases}${overdue > 0 ? `, ${overdue} overdue` : ''}`;
}

/** "7:55 pm" today, "Yesterday, 9:10 pm", "Thu, Nov 19" (design 3.4). */
export function sentWords(iso: string, now: Date, timeZone: string): string {
  const at = new Date(iso);
  const day = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);
  const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone })
    .format(at)
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
  if (day(at) === day(now)) return clock;
  if (day(at) === day(new Date(now.getTime() - 86_400_000))) return `Yesterday, ${clock}`;
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone,
  }).format(at);
}

// ------------------------------------------------------------------ the case page (3.7)

export const KIND_CHIPS: Record<CaseKind, string> = {
  REFUND: 'Refund',
  ORDER_HELP: 'Order help',
  ABOUT_COURIER: 'About a courier',
  FROM_COURIER: 'From a courier',
};

export const STATUS_CHIPS: Record<CaseStatus, string> = {
  SENT: 'Sent',
  IN_REVIEW: 'In review',
  NEEDS_INFO: 'Waiting for the customer',
  ON_HOLD: 'On hold',
  APPROVED: 'Approved',
  PART_APPROVED: 'Partly approved',
  REJECTED: 'Rejected',
  UPHELD: 'Upheld',
  DISMISSED: 'Dismissed',
  CLOSED: 'Closed',
  CLOSED_NO_REPLY: 'Closed: no reply',
  WITHDRAWN: 'Withdrawn',
};

export const isOpenStatus = (status: CaseStatus) => status === 'SENT' || status === 'IN_REVIEW';

/** "Hana K." from "Hana Kim" (design 0: staff see short names outside the Customer panel). */
export function shortPerson(name: string | null | undefined): string {
  if (!name) return 'Deleted customer';
  const [first, ...rest] = name.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${last.charAt(0)}.` : (first ?? name);
}

export const firstName = (name: string | null | undefined) =>
  name?.trim().split(/\s+/)[0] ?? 'the customer';

/** The case title (design 3.7). */
export function caseTitle(
  kind: CaseKind,
  facts: {
    customer: string | null;
    courier: string | null;
    orderNumber: string;
    incident: string | null;
    cancel: boolean;
  },
): string {
  const customer = shortPerson(facts.customer);
  if (kind === 'ABOUT_COURIER') return `${customer}'s report about ${facts.courier ?? 'a courier'}`;
  if (kind === 'FROM_COURIER') {
    return `${facts.courier ?? 'The courier'}'s report: ${(facts.incident ?? 'a problem').toLowerCase()}`;
  }
  if (kind === 'ORDER_HELP') {
    return facts.cancel
      ? `${customer} asked to cancel order ${facts.orderNumber}`
      : `${customer} says order ${facts.orderNumber} is late`;
  }
  return `${customer}'s request about order ${facts.orderNumber}`;
}

/** "You have this · since 8:24 pm" / "Noor Rahman has this · since 8:24 pm · idle 1 h". */
export function holderWords(
  holder: { name: string; since: string | null; idle: boolean; mine: boolean } | null,
  clock: (iso: string) => string,
): string {
  if (!holder) return 'Unassigned';
  const since = holder.since ? ` · since ${clock(holder.since)}` : '';
  const idle = holder.idle ? ' · idle 1 h' : '';
  return holder.mine ? `You have this${since}` : `${holder.name} has this${since}${idle}`;
}

/**
 * A due timer's words split before the figure, so the figure and its unit never break apart in a
 * narrow column ("Due soon ·" / "4 min", F9's rule): `figure` is rendered unbroken.
 */
export function dueParts(words: string): { lead: string; figure: string } {
  const match = /^(.*?)(\d.*)$/.exec(words);
  return match ? { lead: match[1] ?? '', figure: match[2] ?? '' } : { lead: words, figure: '' };
}

const wordFor = (table: Readonly<Record<string, string>>, key: string) =>
  Object.entries(table).find(([entry]) => entry.toLowerCase() === key.toLowerCase())?.[1];

/** A report's decision as the partner page's Reports tab words it: "Upheld", "Dismissed", "Open". */
export const reportDecisionWords = (outcome: string | null) =>
  outcome ? (wordFor({ upheld: 'Upheld', dismissed: 'Dismissed' }, outcome) ?? 'Decided') : 'Open';

/** What an upheld report led to: "Warned", "Suspended", "Banned", "No further action". */
export const reportActionWords = (action: string | null) =>
  action
    ? (wordFor(
        {
          warned: 'Warned',
          warn: 'Warned',
          suspended: 'Suspended',
          suspend: 'Suspended',
          // F11 A92.5: a report upheld with a ban.
          banned: 'Banned',
          ban: 'Banned',
          none: 'No further action',
        },
        action,
      ) ?? '—')
    : '—';

export interface CaseTimes {
  promised: { from: string; to: string } | null;
  deliveredAt: string | null;
  /** F8's record on the delivery: 'code', 'staff-confirmed', 'admin-override', 'demo'. */
  handover: string | null;
}

export interface HandedOverBy {
  reason: string | null;
  staff: { name: string | null; role: string } | null;
}

const ROLE_WORDS: Record<string, string> = {
  support: 'Support',
  admin: 'Admin',
  kitchen: 'Kitchen',
  content_editor: 'Content',
};

/**
 * A72.1, design 3.11: the case's times as rows, "Promised 7:35 pm–7:50 pm", "Delivered 7:46 pm ·
 * with the code" (or "confirmed by Morgan Diaz (Support)", "marked by …", "our own driver") and,
 * when it came after the window, "Late by 38 min". `clock` words a time in the store's zone.
 */
export function caseTimesRows(
  times: CaseTimes,
  by: HandedOverBy | null,
  clock: (iso: string) => string,
): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (times.promised) {
    rows.push({
      label: 'Promised',
      value: `${clock(times.promised.from)}–${clock(times.promised.to)}`,
    });
  }
  if (!times.deliveredAt) return rows;
  const who = by?.staff?.name
    ? `${by.staff.name} (${ROLE_WORDS[by.staff.role] ?? by.staff.role})`
    : null;
  const how =
    times.handover === 'code'
      ? 'with the code'
      : times.handover === 'staff-confirmed'
        ? `confirmed by ${who ?? 'Foodz staff'}`
        : times.handover === 'admin-override'
          ? `marked by ${who ?? 'an admin'}`
          : by?.reason === 'own-driver'
            ? 'our own driver'
            : by?.reason === 'customer-collected'
              ? 'collected by the customer'
              : who
                ? `marked by ${who}`
                : null;
  rows.push({
    label: 'Delivered',
    value: how ? `${clock(times.deliveredAt)} · ${how}` : clock(times.deliveredAt),
  });
  if (times.promised) {
    const late = Math.floor(
      (Date.parse(times.deliveredAt) - Date.parse(times.promised.to)) / 60_000,
    );
    if (late >= 1) rows.push({ label: 'Late by', value: `${late} min` });
  }
  return rows;
}

/**
 * The urgent banner's rows (A70.6, acceptance U1): newest first, so the case happening now is
 * always named; three at most, the rest counted.
 */
export function urgentBannerRows<T extends { at: string }>(urgent: readonly T[]) {
  const sorted = urgent.toSorted((a, b) => b.at.localeCompare(a.at));
  return { shown: sorted.slice(0, 3), more: Math.max(0, sorted.length - 3) };
}
