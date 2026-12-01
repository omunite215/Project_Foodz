import { plural } from '@/lib/format';
import type {
  BanEffectLine,
  HistoryEntry,
  RoleChoice,
  UserFlag,
  UserRow,
  UsersQuery,
  UserTab,
} from '@/server/modules/users/schema';
import { USER_FLAGS } from '@/server/modules/users/schema';

/*
 * The words the staff user screens build in the browser (F11 design 0, 1 to 3). Everything
 * about a person (status, dates, effects, history, previews, refusals) comes from the server;
 * these are labels, counts, the undo countdown and the dialogs' fixed lines. Staff copy uses
 * names, never "he" or "she".
 */

// ------------------------------------------------------------------ the list (1.2 to 1.7)

export const TAB_LABELS: Record<UserTab, string> = {
  all: 'All',
  customers: 'Customers',
  partners: 'Partners',
  staff: 'Staff',
  banned: 'Banned',
};

/** "Banned, 3 accounts": the tab's name, its count drawn by CSS (design Names). */
export const tabName = (tab: UserTab, count: number) =>
  `${TAB_LABELS[tab]}, ${plural(count, 'account')}`;

/** The base tab menu: "All (1,284)". */
export const tabMenuText = (tab: UserTab, count: number) =>
  `${TAB_LABELS[tab]} (${count.toLocaleString('en-US')})`;

export const ROLE_FILTER_LABELS: Record<UsersQuery['role'][number], string> = {
  customer: 'Customer',
  applicant: 'Applicant',
  partner: 'Partner',
  kitchen: 'Kitchen',
  support: 'Support',
  content_editor: 'Content editor',
  admin: 'Admin',
};

/** Staff roles are filters only for ADMIN and the demo admin (U16). */
export const STAFF_ROLE_FILTERS = ['kitchen', 'support', 'content_editor', 'admin'] as const;

export const STATUS_FILTER_LABELS: Record<UsersQuery['status'], string> = {
  any: 'Any',
  active: 'Active',
  banned: 'Banned',
  'ban-ends-7d': 'Ban ends within 7 days',
  'ban-pending': 'Ban waiting for a delivery',
  unconfirmed: 'Email not confirmed',
};

export const FLAG_LABELS: Record<UserFlag, string> = {
  'frequent-requests': 'Frequent requests',
  'upheld-reports': '3 upheld reports in 30 days',
  'plate-used': 'Plate also used',
  'id-used': 'ID also used',
  'shared-phone': 'Same phone as a banned account',
  'shared-card': 'Card also used by a banned account',
  'no-two-factor': 'No two-factor',
};

/** "No two-factor" is a filter for ADMIN only (design 1.2). */
export const flagFiltersFor = (admin: boolean): readonly UserFlag[] =>
  admin ? USER_FLAGS : USER_FLAGS.filter((flag) => flag !== 'no-two-factor');

export const SEEN_LABELS: Record<UsersQuery['seen'], string> = {
  any: 'Any time',
  'active-7d': 'Active in the last 7 days',
  'idle-90d': 'Not seen for 90 days',
};

export const filtersButtonText = (count: number) => (count > 0 ? `Filters · ${count}` : 'Filters');
export const filtersButtonName = (count: number) =>
  count > 0 ? `Filters, ${count} active` : 'Filters';

export interface ActiveChip {
  key: string;
  label: string;
  /** The query without this filter. */
  without: Partial<UsersQuery>;
}

/** The removable chips under the toolbar, in the sheet's order (F10 3.3). */
export function activeChips(query: UsersQuery): ActiveChip[] {
  const chips: ActiveChip[] = [];
  for (const role of query.role) {
    chips.push({
      key: `role-${role}`,
      label: ROLE_FILTER_LABELS[role],
      without: { role: query.role.filter((value) => value !== role) },
    });
  }
  if (query.status !== 'any') {
    chips.push({
      key: 'status',
      label: STATUS_FILTER_LABELS[query.status],
      without: { status: 'any' },
    });
  }
  for (const flag of query.flag) {
    chips.push({
      key: `flag-${flag}`,
      label: FLAG_LABELS[flag],
      without: { flag: query.flag.filter((value) => value !== flag) },
    });
  }
  if (query.joinedFrom || query.joinedTo) {
    chips.push({
      key: 'joined',
      label: joinedChipText(query.joinedFrom, query.joinedTo),
      without: { joinedFrom: undefined, joinedTo: undefined },
    });
  }
  if (query.seen !== 'any') {
    chips.push({ key: 'seen', label: SEEN_LABELS[query.seen], without: { seen: 'any' } });
  }
  return chips;
}

const isoDay = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });

function joinedChipText(from: string | undefined, to: string | undefined): string {
  if (from && to) return `Joined ${isoDay(from)} to ${isoDay(to)}`;
  if (from) return `Joined from ${isoDay(from)}`;
  return `Joined until ${isoDay(to ?? '')}`;
}

/** "2 flags" on the compact chip; its sr text lists them (design Names). */
export const flagsCountText = (count: number) => plural(count, 'flag');
export const flagsSrText = (flags: readonly { words: string }[]) =>
  `${flagsCountText(flags.length)}: ${flags.map((flag) => flag.words).join(', ')}`;

export interface OrdersCell {
  /** What shows ("6 orders", "212 deliveries", "1 case", "—"). */
  main: string;
  /** A second line ("6 orders" under a courier's deliveries). */
  second: string | null;
  /** Read in place of a dash. */
  sr: string | null;
}

/** The Orders column (design 1.4): couriers lead with deliveries; staff read "Cases held". */
export function ordersCell(row: UserRow, staffTab: boolean): OrdersCell {
  if (staffTab || row.casesHeld !== null) {
    if (staffTab) {
      return row.casesHeld && row.casesHeld > 0
        ? { main: plural(row.casesHeld, 'case'), second: null, sr: null }
        : { main: '—', second: null, sr: 'No cases held' };
    }
    return { main: '—', second: null, sr: "Staff accounts can't order food" };
  }
  const orders = row.ordersCount ?? 0;
  if (row.deliveriesCount !== null && row.deliveriesCount > 0) {
    return {
      main: plural(row.deliveriesCount, 'delivery', 'deliveries'),
      second: orders > 0 ? plural(orders, 'order') : null,
      sr: null,
    };
  }
  if (orders === 0) return { main: '—', second: null, sr: 'No orders' };
  return { main: plural(orders, 'order'), second: null, sr: null };
}

/** The menu's label lines (design 1.7) beyond the server's own line. */
export const READ_ONLY_DEMO = 'Read-only in the demo';

// ------------------------------------------------------------------ the undo strip (2.3)

/**
 * "8 min left", "1 min left", "under a minute left", with the spoken twin ("8 minutes left").
 * Null once the window has closed. Recomputed every 30 s; never announced.
 */
export function undoLeft(
  untilIso: string,
  nowMs: number,
): { words: string; spoken: string } | null {
  const left = Date.parse(untilIso) - nowMs;
  if (!(left > 0)) return null;
  const minutes = Math.floor(left / 60_000);
  if (minutes < 1) return { words: 'under a minute left', spoken: 'under a minute left' };
  return { words: `${minutes} min left`, spoken: `${plural(minutes, 'minute')} left` };
}

/** "2 minutes ago", "1 minute ago", "a moment ago". */
export function agoWords(sinceIso: string, nowMs: number): string {
  const minutes = Math.floor(Math.max(0, nowMs - Date.parse(sinceIso)) / 60_000);
  if (minutes < 1) return 'a moment ago';
  return `${plural(minutes, 'minute')} ago`;
}

/** "You banned Mila 2 minutes ago." / "You set this ban 2 minutes ago." */
export const undoStripText = (
  pending: boolean,
  firstName: string,
  sinceIso: string,
  nowMs: number,
) =>
  pending
    ? `You set this ban ${agoWords(sinceIso, nowMs)}.`
    : `You banned ${firstName} ${agoWords(sinceIso, nowMs)}.`;

export const UNDO_OVER = 'The time to undo this ban is over.';

// ------------------------------------------------------------------ dialogs (3)

export const BAN_STEP_UP_HINT =
  'We ask for a code before changing who can use Foodz, at most every 10 minutes.';

export const BAN_DURATION_LABELS = {
  none: 'No end date',
  '24': '24 hours',
  '168': '7 days',
  '720': '30 days',
  until: 'Until a date…',
} as const;
export type DurationChoice = keyof typeof BAN_DURATION_LABELS;

/** The change dialog's "24 hours from now" (design 3.6). */
export const CHANGE_DURATION_LABELS: Record<DurationChoice, string> = {
  none: 'No end date',
  '24': '24 hours from now',
  '168': '7 days from now',
  '720': '30 days from now',
  until: 'Until a date…',
};

/** The end the duration names, before the server decides (the preview line, design 3.2). */
export function durationPreviewText(
  choice: DurationChoice,
  nowMs: number,
  timeZone: string,
  until: { date: string; time: string } | null,
): string {
  if (choice === 'none') return 'No end date. It stays until someone lifts it.';
  if (choice === 'until') {
    if (!until?.date || !until.time) return 'Choose a date and a time.';
    const at = storeTimeToInstant(until.date, until.time, timeZone);
    return at ? `Until ${dateTimeText(at, timeZone)} (Boston time)` : 'Choose a date and a time.';
  }
  return `Until ${dateTimeText(new Date(nowMs + Number(choice) * 3_600_000), timeZone)} (Boston time)`;
}

/** "Fri, Nov 20, 2026, 8:45 pm" in store time. */
export function dateTimeText(at: Date, timeZone: string): string {
  const day = at.toLocaleDateString('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const time = at
    .toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
  return `${day}, ${time}`;
}

/** A store-time wall clock ("2026-11-27", "20:45") as an instant, across clock changes. */
export function storeTimeToInstant(date: string, time: string, timeZone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const clock = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match || !clock) return null;
  const [, y, m, d] = match;
  const [, hh, mm] = clock;
  const guess = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm));
  // The zone's offset at the guess, then once more at the corrected instant.
  const offsetAt = (ms: number) => {
    const local = new Date(ms).toLocaleString('en-US', { timeZone, hour12: false });
    const parsed = Date.parse(`${local} UTC`);
    return Number.isNaN(parsed) ? 0 : parsed - ms;
  };
  const first = guess - offsetAt(guess);
  const second = guess - offsetAt(first);
  return Number.isFinite(second) ? new Date(second) : null;
}

/** The store-time date and time of an instant, for the "Until a date…" inputs. */
export function instantToStoreTime(iso: string, timeZone: string): { date: string; time: string } {
  const at = new Date(iso);
  const pick = (options: Intl.DateTimeFormatOptions) =>
    at.toLocaleString('en-CA', { timeZone, ...options });
  const date = pick({ year: 'numeric', month: '2-digit', day: '2-digit' });
  const time = pick({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return { date, time };
}

/** F11 3.3: the reason a report's category prefills (never naming the customer or the order). */
export const REPORT_BAN_REASON: Record<string, string> = {
  LATE: 'Repeated very late deliveries',
  RUDE: 'Abusive or threatening behaviour',
  UNSAFE_DRIVING: 'Unsafe driving',
  FOOD_TAMPERED: "Tampering with customers' food",
  EXTRA_MONEY: 'Asked customers for extra money',
  OTHER: '',
};

/** F6's `withStarter`: a preset fills an empty reason or adds a line; typed text stays. */
export function withPreset(current: string, preset: string): string {
  if (current.includes(preset)) return current;
  const trimmed = current.trimEnd();
  return trimmed ? `${trimmed}\n${preset}` : preset;
}

// ------------------------------------------------------------------ change role (3.9)

export const ROLE_CHOICE_LINES: Record<RoleChoice, { label: string; line: string }> = {
  customer: { label: 'Customer', line: 'Orders food. No staff tools.' },
  kitchen: { label: 'Kitchen', line: 'The order board on the kitchen tablet.' },
  support: { label: 'Support', line: 'Orders, support cases, partners and users.' },
  content_editor: { label: 'Content editor', line: 'Menu, campaigns, the blog and site pages.' },
  admin: { label: 'Admin', line: 'Everything, including roles, payouts and lifting bans.' },
};

/** The outcome box for the chosen role (design 3.9). */
export function roleOutcomeLines(
  from: RoleChoice,
  to: RoleChoice,
  firstName: string,
  casesHeld: { count: number; numbers: number[] },
  emailed: boolean,
): string[] {
  const lines = [`${firstName} will be signed out everywhere.`];
  const holdsCases = from === 'support' || from === 'admin';
  const casesLine =
    holdsCases && casesHeld.count > 0
      ? `${firstName}'s ${plural(casesHeld.count, 'case')} (${casesHeld.numbers.join(', ')}) ${casesHeld.count === 1 ? 'goes' : 'go'} back to unassigned.`
      : null;
  if (from === 'customer') {
    lines.push(
      `Staff tools need two-factor sign-in, which ${firstName} sets up at the next sign-in.`,
      `Staff accounts can't order food, so ${firstName} will need a separate account to order.`,
    );
  } else if (to === 'customer') {
    if (casesLine) lines.push(casesLine);
    lines.push(`${firstName} loses access to staff tools.`);
  } else if (casesLine && to !== 'support' && to !== 'admin') {
    lines.push(casesLine);
  }
  if (emailed) lines.push(`We'll email ${firstName}.`);
  return lines;
}

// ------------------------------------------------------------------ history (2.9)

export interface HistoryDay {
  dayKey: string;
  dayWords: string;
  entries: HistoryEntry[];
}

/** Entries (newest first) grouped under their day's heading, in order. */
export function historyDays(entries: readonly HistoryEntry[]): HistoryDay[] {
  const days: HistoryDay[] = [];
  for (const entry of entries) {
    const last = days.at(-1);
    if (last && last.dayKey === entry.dayKey) last.entries.push(entry);
    else days.push({ dayKey: entry.dayKey, dayWords: entry.dayWords, entries: [entry] });
  }
  return days;
}

// ------------------------------------------------------------------ refusals (3.10)

/** The words a refusal carries, or its message. */
export function refusalText(failure: { message: string; details?: Record<string, unknown> }) {
  return typeof failure.details?.words === 'string' ? failure.details.words : failure.message;
}

/** Codes whose dialog becomes "Close" only (design 3.1, 3.10). */
const CLOSE_ONLY = new Set([
  'CANNOT_BAN_SELF',
  'STAFF_NEEDS_ADMIN',
  'LIFT_NEEDS_ADMIN',
  'LAST_ADMIN',
  'DEMO_ACCOUNT',
  'DEMO_READ_ONLY',
  'ALREADY_BANNED',
  'NOT_BANNED',
  'STALE_VERSION',
  'UNDO_WINDOW_OVER',
  'COURIER_BUSY',
  'NOT_FOUND',
  'FORBIDDEN',
]);

export const isCloseOnly = (failure: { code: string; details?: Record<string, unknown> }) =>
  failure.details?.closeOnly === true || CLOSE_ONLY.has(failure.code);

/** A first name from a full name ("Mila Novak" → "Mila"). */
export const firstNameOf = (name: string) => name.trim().split(/\s+/)[0] ?? name;

// ------------------------------------------------------------------ what the ban did (2.4)

/** The planned order (review P2): sessions, orders by number, courier, cases, ratings, email. */
const EFFECT_RANK: Partial<Record<BanEffectLine['kind'], number>> = {
  sessions: 0,
  'order-cancel': 1,
  'order-bring-back': 1,
  'order-unpaid': 1,
  'order-finish': 1,
  'courier-offline': 2,
  'offer-withdrawn': 3,
  'delivery-released': 4,
  'carried-now': 5,
  'cases-released': 6,
  ratings: 7,
  email: 9,
};

const orderNumberOf = (effect: BanEffectLine) => /Order (\S+)/.exec(effect.words)?.[1] ?? '';

export function plannedOrder(effects: readonly BanEffectLine[]): BanEffectLine[] {
  return effects.toSorted(
    (a, b) =>
      (EFFECT_RANK[a.kind] ?? 8) - (EFFECT_RANK[b.kind] ?? 8) ||
      orderNumberOf(a).localeCompare(orderNumberOf(b), 'en-US', { numeric: true }),
  );
}

const NUMBER_THEN_UNIT = /(\d) (?=(?:min|h|days?)\b)/g;

/** "Banned · ends in 1 h": the number and its unit never break apart (acceptance N1). */
export const keepNumberWithUnit = (text: string): string =>
  text.replaceAll(NUMBER_THEN_UNIT, '$1\u00A0');
