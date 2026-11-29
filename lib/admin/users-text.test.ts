import { describe, expect, it } from 'vitest';
import type { HistoryEntry, UserRow, UsersQuery } from '@/server/modules/users/schema';
import { usersQueryInput } from '@/server/modules/users/schema';
import {
  activeChips,
  agoWords,
  dateTimeText,
  durationPreviewText,
  filtersButtonName,
  filtersButtonText,
  flagFiltersFor,
  flagsSrText,
  historyDays,
  instantToStoreTime,
  isCloseOnly,
  keepNumberWithUnit,
  ordersCell,
  plannedOrder,
  refusalText,
  roleOutcomeLines,
  storeTimeToInstant,
  tabMenuText,
  tabName,
  undoLeft,
  undoStripText,
  withPreset,
} from './users-text';

const ZONE = 'America/New_York';
const T = Date.parse('2026-11-21T01:45:00.000Z'); // Fri, Nov 20, 2026, 8:45 pm in Boston
const query = (patch: Partial<UsersQuery> = {}): UsersQuery => ({
  ...usersQueryInput.parse({}),
  ...patch,
});

const row = (patch: Partial<UserRow> = {}): UserRow => ({
  id: 'u1',
  name: 'Mila Novak',
  email: 'mila.customer@foodz.example',
  roleKind: 'customer',
  roleWords: 'Customer',
  statusKind: 'active',
  statusWords: 'Active',
  statusSpokenWords: 'Active',
  endsAt: null,
  joinedAt: '2026-10-02T12:00:00.000Z',
  joinedWords: 'Oct 2, 2026',
  lastSeenAt: null,
  lastSeenWords: 'Today',
  activeNow: false,
  ordersCount: 6,
  deliveriesCount: null,
  casesHeld: null,
  flags: [],
  match: null,
  demo: false,
  sample: false,
  you: false,
  lastAdmin: false,
  masked: false,
  actions: {
    ban: true,
    signOut: true,
    changeRole: false,
    lift: false,
    change: false,
    cancelPending: false,
    undo: null,
    readOnly: false,
    line: null,
  },
  version: 1,
  ...patch,
});

describe('the list words (design 1.2 to 1.4)', () => {
  it('names tabs with their counts in words', () => {
    expect(tabName('banned', 3)).toBe('Banned, 3 accounts');
    expect(tabName('staff', 1)).toBe('Staff, 1 account');
    expect(tabMenuText('all', 1284)).toBe('All (1,284)');
  });

  it('says how many filters are on, on the button and in its name', () => {
    expect(filtersButtonText(0)).toBe('Filters');
    expect(filtersButtonText(2)).toBe('Filters · 2');
    expect(filtersButtonName(2)).toBe('Filters, 2 active');
  });

  it('offers "No two-factor" to admins only', () => {
    expect(flagFiltersFor(true)).toContain('no-two-factor');
    expect(flagFiltersFor(false)).not.toContain('no-two-factor');
  });

  it('turns every active filter into a removable chip', () => {
    const chips = activeChips(
      query({
        role: ['customer', 'partner'],
        status: 'banned',
        flag: ['shared-phone'],
        joinedFrom: '2026-10-01',
        seen: 'idle-90d',
      }),
    );
    expect(chips.map((chip) => chip.label)).toEqual([
      'Customer',
      'Partner',
      'Banned',
      'Same phone as a banned account',
      'Joined from Oct 1, 2026',
      'Not seen for 90 days',
    ]);
    expect(chips[0]?.without).toEqual({ role: ['partner'] });
    expect(chips[2]?.without).toEqual({ status: 'any' });
  });

  it('reads compact flags as a list', () => {
    expect(
      flagsSrText([
        { words: 'Same phone as a banned account' },
        { words: 'Card also used by a banned account' },
      ]),
    ).toBe('2 flags: Same phone as a banned account, Card also used by a banned account');
  });

  it('leads a courier with deliveries and reads staff as "can\'t order food"', () => {
    expect(ordersCell(row(), false)).toEqual({ main: '6 orders', second: null, sr: null });
    expect(ordersCell(row({ ordersCount: 0 }), false)).toEqual({
      main: '—',
      second: null,
      sr: 'No orders',
    });
    expect(ordersCell(row({ deliveriesCount: 212 }), false)).toEqual({
      main: '212 deliveries',
      second: '6 orders',
      sr: null,
    });
    expect(ordersCell(row({ ordersCount: null, casesHeld: 1 }), false).sr).toBe(
      "Staff accounts can't order food",
    );
    expect(ordersCell(row({ ordersCount: null, casesHeld: 1 }), true).main).toBe('1 case');
  });
});

describe('the undo strip (design 2.3)', () => {
  const until = new Date(T + 8 * 60_000 + 20_000).toISOString();
  it('counts down in words, never seconds', () => {
    expect(undoLeft(until, T)).toEqual({ words: '8 min left', spoken: '8 minutes left' });
    expect(undoLeft(until, T + 8 * 60_000)).toEqual({
      words: 'under a minute left',
      spoken: 'under a minute left',
    });
    expect(undoLeft(until, T + 9 * 60_000)).toBeNull();
  });

  it('says who banned and when', () => {
    const since = new Date(T - 2 * 60_000).toISOString();
    expect(undoStripText(false, 'Mila', since, T)).toBe('You banned Mila 2 minutes ago.');
    expect(undoStripText(true, 'Grace', since, T)).toBe('You set this ban 2 minutes ago.');
    expect(agoWords(new Date(T).toISOString(), T)).toBe('a moment ago');
  });
});

describe('dates in store time (B9)', () => {
  it('writes the panel and dialog form', () => {
    expect(dateTimeText(new Date(T), ZONE)).toBe('Fri, Nov 20, 2026, 8:45 pm');
  });

  it('turns a Boston wall clock into an instant across the clock change', () => {
    expect(storeTimeToInstant('2026-11-27', '20:45', ZONE)?.toISOString()).toBe(
      '2026-11-28T01:45:00.000Z',
    );
    // Summer time: four hours behind UTC.
    expect(storeTimeToInstant('2026-07-04', '12:00', ZONE)?.toISOString()).toBe(
      '2026-07-04T16:00:00.000Z',
    );
    expect(storeTimeToInstant('nope', '12:00', ZONE)).toBeNull();
    expect(instantToStoreTime('2026-11-28T01:45:00.000Z', ZONE)).toEqual({
      date: '2026-11-27',
      time: '20:45',
    });
  });

  it('previews the end the duration names', () => {
    expect(durationPreviewText('none', T, ZONE, null)).toBe(
      'No end date. It stays until someone lifts it.',
    );
    expect(durationPreviewText('24', T, ZONE, null)).toBe(
      'Until Sat, Nov 21, 2026, 8:45 pm (Boston time)',
    );
    expect(durationPreviewText('until', T, ZONE, { date: '', time: '' })).toBe(
      'Choose a date and a time.',
    );
  });
});

describe('dialog lines (design 3)', () => {
  it('adds a preset as a line and never replaces typed text', () => {
    expect(withPreset('', 'Breaking our Terms')).toBe('Breaking our Terms');
    expect(withPreset('Typed', 'Breaking our Terms')).toBe('Typed\nBreaking our Terms');
    expect(withPreset('Breaking our Terms', 'Breaking our Terms')).toBe('Breaking our Terms');
  });

  it("says what a role change does, with names and never 'he' or 'she'", () => {
    expect(
      roleOutcomeLines('customer', 'support', 'Priya', { count: 0, numbers: [] }, true),
    ).toEqual([
      'Priya will be signed out everywhere.',
      'Staff tools need two-factor sign-in, which Priya sets up at the next sign-in.',
      "Staff accounts can't order food, so Priya will need a separate account to order.",
      "We'll email Priya.",
    ]);
    expect(
      roleOutcomeLines('support', 'customer', 'Noor', { count: 1, numbers: [501] }, true),
    ).toEqual([
      'Noor will be signed out everywhere.',
      "Noor's 1 case (501) goes back to unassigned.",
      'Noor loses access to staff tools.',
      "We'll email Noor.",
    ]);
    const lines = roleOutcomeLines(
      'support',
      'kitchen',
      'Noor',
      { count: 1, numbers: [501] },
      true,
    );
    expect(lines).toContain("Noor's 1 case (501) goes back to unassigned.");
    expect(lines.join(' ')).not.toMatch(/\b(he|she|his|her)\b/i);
  });

  it('reads refusals in the server words and knows which close the dialog', () => {
    expect(
      refusalText({ message: 'Fallback', details: { words: 'Mila is already banned.' } }),
    ).toBe('Mila is already banned.');
    expect(refusalText({ message: 'Fallback' })).toBe('Fallback');
    expect(isCloseOnly({ code: 'STALE_VERSION' })).toBe(true);
    expect(isCloseOnly({ code: 'RATE_LIMITED' })).toBe(false);
    expect(isCloseOnly({ code: 'X', details: { closeOnly: true } })).toBe(true);
  });
});

const entry = (id: string, dayKey: string): HistoryEntry => ({
  id,
  at: '2026-11-20T00:00:00.000Z',
  dayKey,
  dayWords: dayKey,
  timeWords: '8:45 pm',
  kind: 'banned',
  sentence: 'Banned by Morgan Diaz (Support)',
  details: [],
  hidden: false,
});

describe('history days (design 2.9)', () => {
  it('groups newest-first entries under their day, in order', () => {
    const days = historyDays([entry('a', 'd2'), entry('b', 'd2'), entry('c', 'd1')]);
    expect(days.map((day) => [day.dayKey, day.entries.map((item) => item.id)])).toEqual([
      ['d2', ['a', 'b']],
      ['d1', ['c']],
    ]);
  });
});

const line = (
  id: string,
  kind: Parameters<typeof plannedOrder>[0][number]['kind'],
  words: string,
) => ({
  id,
  kind,
  state: 'done' as const,
  words,
  at: null,
  link: null,
});

describe('what the ban did, in the planned order (review P2)', () => {
  it('lists sessions, orders by number, courier lines, cases, ratings, then the email', () => {
    const sorted = plannedOrder([
      line('a', 'order-cancel', 'Order S1105 cancelled'),
      line('b', 'email', 'Email sent'),
      line('c', 'sessions', 'Signed out of 2 devices'),
      line('d', 'order-finish', 'Order S1101 is finishing'),
      line('e', 'ratings', '2 ratings set aside'),
      line('f', 'courier-offline', 'Taken offline'),
      line('g', 'order-finish', 'Order S1107 is finishing'),
    ]);
    expect(sorted.map((item) => item.id)).toEqual(['c', 'd', 'a', 'g', 'f', 'e', 'b']);
  });
});

describe('a status keeps its number with its unit (acceptance N1)', () => {
  it('joins "1 h", "12 min" and "3 days" with a non-breaking space', () => {
    expect(keepNumberWithUnit('Banned · ends in 1 h')).toBe('Banned · ends in 1 h');
    expect(keepNumberWithUnit('Banned · ends in 12 min')).toBe('Banned · ends in 12 min');
    expect(keepNumberWithUnit('Banned · ends in 3 days')).toBe('Banned · ends in 3 days');
  });

  it('leaves other spaces alone', () => {
    expect(keepNumberWithUnit('Ban starts after order 1073')).toBe('Ban starts after order 1073');
    expect(keepNumberWithUnit('Email not confirmed')).toBe('Email not confirmed');
  });
});
