import { describe, expect, it } from 'vitest';
import {
  authorize,
  classifySearch,
  endProblem,
  endsAtFor,
  leavesNoAdmin,
  planEffects,
  previewChange,
  type PreviewFacts,
  previewToken,
  roleKindOf,
  sortEffects,
  statusKindOf,
  storeTimeToUtc,
  type TargetFacts,
  usersTimings,
  type Viewer,
} from './rules';
import { usersQueryFromSearch } from './schema';

const ZONE = 'America/New_York';
const NOW = new Date('2026-11-21T01:45:00Z'); // Fri, Nov 20, 2026, 8:45 pm in Boston

const morgan: Viewer = { userId: 'morgan', role: 'support', isDemo: false, twoFactor: true };
const daniel: Viewer = { userId: 'daniel', role: 'admin', isDemo: false, twoFactor: true };
const demoAdmin: Viewer = { userId: 'demo', role: 'admin', isDemo: true, twoFactor: false };

const customer = (over: Partial<TargetFacts> = {}): TargetFacts => ({
  id: 'mila',
  role: 'customer',
  firstName: 'Mila',
  isDemo: false,
  deleted: false,
  activeAdmin: false,
  otherActiveAdmins: 2,
  ban: null,
  hasPartnerRow: false,
  orderInProgress: null,
  carrying: null,
  ...over,
});
const banned = (over: Partial<NonNullable<TargetFacts['ban']>> = {}) => ({
  id: 'ban',
  state: 'ACTIVE' as const,
  bannedBy: 'morgan',
  createdAt: new Date(NOW.getTime() - 2 * 60_000),
  ...over,
});

describe('authorize: the access table (K6.1)', () => {
  it('lets SUPPORT and ADMIN ban a customer, and refuses everyone else', () => {
    expect(authorize(morgan, customer(), 'ban', NOW).ok).toBe(true);
    expect(authorize(daniel, customer(), 'ban', NOW).ok).toBe(true);
    for (const role of ['kitchen', 'content_editor', 'customer', 'partner'] as const) {
      expect(authorize({ ...morgan, role }, customer(), 'ban', NOW)).toMatchObject({
        ok: false,
        code: 'FORBIDDEN',
      });
    }
  });

  it('refuses staff without two-factor, and the demo admin anything but reading', () => {
    expect(authorize({ ...morgan, twoFactor: false }, customer(), 'read', NOW)).toMatchObject({
      code: 'TWO_FACTOR_REQUIRED',
    });
    expect(authorize(demoAdmin, customer(), 'read', NOW).ok).toBe(true);
    expect(authorize(demoAdmin, customer(), 'ban', NOW)).toMatchObject({ code: 'DEMO_READ_ONLY' });
  });

  it('hides staff from SUPPORT (404) and refuses a direct ban in words (A94.2)', () => {
    const noor = customer({ id: 'noor', role: 'support', firstName: 'Noor' });
    expect(authorize(morgan, noor, 'read', NOW)).toMatchObject({ code: 'NOT_FOUND' });
    expect(authorize(morgan, noor, 'ban', NOW)).toMatchObject({
      code: 'STAFF_NEEDS_ADMIN',
      words: 'Only an admin can ban a staff account.',
    });
    expect(authorize(daniel, noor, 'ban', NOW).ok).toBe(true);
  });

  it('refuses yourself, demo accounts, deleted accounts and a second ban', () => {
    expect(authorize(daniel, customer({ id: 'daniel', role: 'admin' }), 'ban', NOW)).toMatchObject({
      code: 'CANNOT_BAN_SELF',
    });
    expect(authorize(daniel, customer({ isDemo: true }), 'ban', NOW)).toMatchObject({
      code: 'DEMO_ACCOUNT',
    });
    expect(authorize(daniel, customer({ deleted: true }), 'read', NOW)).toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(authorize(morgan, customer({ ban: banned() }), 'ban', NOW)).toMatchObject({
      code: 'ALREADY_BANNED',
      words: 'Mila is already banned.',
    });
    expect(authorize(daniel, customer({ ban: banned() }), 'ban', NOW)).toMatchObject({
      words: 'Mila is already banned. Change the end date instead.',
    });
  });

  it('protects the last active admin (A94.3)', () => {
    const robin = customer({
      id: 'robin',
      role: 'admin',
      firstName: 'Robin',
      activeAdmin: true,
      otherActiveAdmins: 0,
    });
    expect(authorize(daniel, robin, 'ban', NOW)).toMatchObject({ code: 'LAST_ADMIN' });
    expect(authorize(daniel, { ...robin, otherActiveAdmins: 1 }, 'ban', NOW).ok).toBe(true);
    expect(leavesNoAdmin(robin, 'support')).toBe(true);
    expect(leavesNoAdmin(robin, 'admin')).toBe(false);
  });

  it('undoes only for whoever banned, within 10 minutes (A93.1)', () => {
    expect(authorize(morgan, customer({ ban: banned() }), 'undo', NOW).ok).toBe(true);
    expect(authorize(daniel, customer({ ban: banned() }), 'undo', NOW)).toMatchObject({
      code: 'FORBIDDEN',
    });
    const old = banned({ createdAt: new Date(NOW.getTime() - 11 * 60_000) });
    expect(authorize(morgan, customer({ ban: old }), 'undo', NOW)).toMatchObject({
      code: 'UNDO_WINDOW_OVER',
      words: 'The 10 minutes to undo are over. Only an admin can lift the ban now.',
    });
  });

  it('lifts and changes for ADMIN only, never a waiting ban (A93.2, A93.3)', () => {
    expect(authorize(morgan, customer({ ban: banned() }), 'lift', NOW)).toMatchObject({
      code: 'LIFT_NEEDS_ADMIN',
      words: 'Only an admin can lift a ban.',
    });
    expect(authorize(daniel, customer({ ban: banned() }), 'lift', NOW).ok).toBe(true);
    expect(
      authorize(daniel, customer({ ban: banned({ state: 'PENDING' }) }), 'change', NOW),
    ).toMatchObject({
      code: 'NOT_BANNED',
    });
    expect(authorize(daniel, customer(), 'lift', NOW)).toMatchObject({ code: 'NOT_BANNED' });
  });

  it('cancels a waiting ban for its setter or an admin (A91.4)', () => {
    const waiting = customer({ ban: banned({ state: 'PENDING', bannedBy: 'daniel' }) });
    expect(authorize(morgan, waiting, 'cancel-pending', NOW)).toMatchObject({ code: 'FORBIDDEN' });
    expect(authorize(daniel, waiting, 'cancel-pending', NOW).ok).toBe(true);
  });

  it('refuses a sign-out everywhere while the courier carries an order (A96.2)', () => {
    expect(
      authorize(morgan, customer({ carrying: '1042', firstName: 'Luis' }), 'sign-out', NOW),
    ).toMatchObject({
      code: 'COURIER_BUSY',
      words: "Luis is carrying order 1042. Try again after it's delivered.",
    });
  });

  it('refuses the role changes A97.2 lists', () => {
    expect(authorize(morgan, customer(), 'change-role', NOW)).toMatchObject({ code: 'FORBIDDEN' });
    expect(authorize(daniel, customer({ ban: banned() }), 'change-role', NOW)).toMatchObject({
      why: 'banned',
    });
    expect(authorize(daniel, customer({ hasPartnerRow: true }), 'change-role', NOW)).toMatchObject({
      why: 'partner',
    });
    expect(
      authorize(
        daniel,
        customer({ orderInProgress: '1076', firstName: 'Priya' }),
        'change-role',
        NOW,
      ),
    ).toMatchObject({
      why: 'order-in-progress',
      words: "Priya has order 1076 in progress. Change the role after it's delivered.",
    });
    expect(authorize(daniel, customer({ id: 'daniel' }), 'change-role', NOW)).toMatchObject({
      why: 'self',
    });
  });
});

describe('end instants in store time (B9)', () => {
  it('turns presets and store wall-clock times into instants', () => {
    expect(endsAtFor({ kind: 'none' }, NOW, ZONE)).toBeNull();
    expect(endsAtFor({ kind: 'for', hours: 168 }, NOW, ZONE)?.toISOString()).toBe(
      '2026-11-28T01:45:00.000Z',
    );
    expect(
      endsAtFor({ kind: 'until', date: '2026-11-27', time: '20:45' }, NOW, ZONE)?.toISOString(),
    ).toBe('2026-11-28T01:45:00.000Z');
    // Summer time: 8:45 pm is 00:45 UTC.
    expect(storeTimeToUtc('2027-06-01', '20:45', ZONE).toISOString()).toBe(
      '2027-06-02T00:45:00.000Z',
    );
  });

  it('keeps the wall-clock time across the clock changes', () => {
    // The skipped hour moves an hour on; the repeated hour takes its first occurrence.
    expect(storeTimeToUtc('2027-03-14', '02:30', ZONE).toISOString()).toBe(
      '2027-03-14T07:30:00.000Z',
    );
    expect(storeTimeToUtc('2026-11-01', '01:30', ZONE).toISOString()).toBe(
      '2026-11-01T05:30:00.000Z',
    );
    expect(storeTimeToUtc('2026-11-02', '09:00', ZONE).toISOString()).toBe(
      '2026-11-02T14:00:00.000Z',
    );
  });

  it('refuses the past, under an hour and over two years (A88.4)', () => {
    expect(endProblem(new Date(NOW.getTime() - 1), NOW)).toBe('past');
    expect(endProblem(new Date(NOW.getTime() + 59 * 60_000), NOW)).toBe('soon');
    expect(endProblem(new Date(NOW.getTime() + 60 * 60_000), NOW)).toBeNull();
    expect(endProblem(new Date('2028-11-22T01:45:00Z'), NOW)).toBe('far');
    expect(endProblem(null, NOW)).toBeNull();
  });
});

describe('roles, statuses and the search (A86)', () => {
  it('names roles and statuses', () => {
    expect(roleKindOf('customer', 'APPLIED')).toBe('applicant');
    expect(roleKindOf('partner', 'SUSPENDED')).toBe('partner-suspended');
    expect(roleKindOf('content_editor', null)).toBe('content-editor');
    expect(statusKindOf({ banState: 'PENDING', emailVerified: true })).toBe('pending');
    expect(statusKindOf({ banState: null, emailVerified: false })).toBe('unconfirmed');
  });

  it.each([
    ['jose', { nameLike: '%jose%', emailLike: '%jose%', phone: null, orderNumber: null }],
    ['José', { nameLike: '%jose%', emailLike: '%josé%' }],
    ['617 555 0188', { phone: '+16175550188', nameLike: null, orderNumber: null }],
    ['+1 (617) 555-0188', { phone: '+16175550188' }],
    ['6175550188', { phone: '+16175550188' }],
    ['1071', { orderNumber: '1071', nameLike: null, phone: null }],
    ['s4004', { orderNumber: 'S4004' }],
    ['50%_off', { nameLike: '%50\\%\\_off%' }],
  ])('classifies %j', (term, expected) => {
    expect(classifySearch(term)).toMatchObject(expected);
  });

  it('matches an account id whole, and nothing under two characters', () => {
    expect(classifySearch('0196A1B2-0000-7000-8000-00000000000A')).toMatchObject({
      id: '0196a1b2-0000-7000-8000-00000000000a',
      nameLike: null,
    });
    expect(classifySearch('a')).toBeNull();
  });

  it('reads the list address, unknown values falling back', () => {
    expect(
      usersQueryFromSearch({
        tab: 'banned',
        flag: 'shared-phone',
        tfa: 'off',
        sort: 'nope',
        page: '3',
      }),
    ).toMatchObject({
      tab: 'banned',
      flag: ['shared-phone', 'no-two-factor'],
      sort: 'joined',
      page: 3,
    });
  });
});

describe('the preview and the plan (A88.2, §2.5)', () => {
  const facts: PreviewFacts = {
    role: 'customer',
    banId: null,
    orders: [
      {
        orderId: 'o1',
        number: '1070',
        status: 'PREPARING',
        paymentStatus: 'PAID',
        deliveryState: null,
      },
      {
        orderId: 'o2',
        number: '1071',
        status: 'READY',
        paymentStatus: 'UNPAID',
        deliveryState: 'ASSIGNED',
      },
    ],
    offers: [],
    beforePickup: [],
    carrying: null,
  };

  it('fingerprints the facts whatever their order, and changes with them', () => {
    const same = previewToken({ ...facts, orders: facts.orders.toReversed() });
    expect(previewToken(facts)).toBe(same);
    expect(previewToken(facts)).toMatch(/^[0-9a-f]{64}$/);
    const placed = {
      ...facts,
      orders: [...facts.orders, { ...facts.orders[0]!, orderId: 'o3', number: '1076' }],
    };
    expect(previewToken(placed)).not.toBe(previewToken(facts));
    expect(previewChange(facts, placed)).toEqual({ kind: 'new-order', number: '1076' });
    const picked = {
      ...facts,
      orders: [facts.orders[0]!, { ...facts.orders[1]!, status: 'PICKED_UP' }],
    };
    expect(previewChange(facts, picked)).toEqual({ kind: 'picked-up', number: '1071' });
  });

  it('plans every effect, unpaid orders always stopped and picked-up food brought back', () => {
    const plan = planEffects(
      {
        partnerId: 'p1',
        online: true,
        offers: ['offer1'],
        beforePickup: ['d1'],
        carriedDeliveryId: 'd2',
        orders: [
          { orderId: 'o1', status: 'PREPARING' },
          { orderId: 'o2', status: 'PICKED_UP' },
          { orderId: 'o3', status: 'PENDING_PAYMENT' },
          { orderId: 'o4', status: 'READY' },
        ],
        staff: false,
        receivesEmail: true,
      },
      new Map([['o4', 'finish']]),
      true,
    );
    expect(plan.map((e) => `${e.kind}${e.targetKey ? `:${e.targetKey}` : ''}`)).toEqual([
      'sessions',
      'realtime',
      'courier-offline',
      'offer-withdrawn:offer1',
      'delivery-released:d1',
      'carried-now:d2',
      'order-cancel:o1',
      'order-bring-back:o2',
      'order-unpaid:o3',
      'order-finish:o4',
      'ratings',
      'flags',
      'late-orders',
      'email',
    ]);
  });
});

describe('the order effects run in (§2.5)', () => {
  it('runs by the table order, late order effects before the email, whatever the planned order', () => {
    const rows = [
      { id: '1', kind: 'email', targetKey: '' },
      { id: '2', kind: 'order-cancel', targetKey: 'o2' },
      { id: '3', kind: 'realtime', targetKey: '' },
      { id: '4', kind: 'order-cancel', targetKey: 'o1' },
      { id: '5', kind: 'courier-offline', targetKey: '' },
      { id: '6', kind: 'unknown', targetKey: '' },
    ];
    expect(sortEffects(rows).map((r) => r.id)).toEqual(['3', '5', '4', '2', '1']);
  });
});

describe('test knobs (Y8.1)', () => {
  it('only shorten, only under the test flag, never in production', () => {
    expect(usersTimings({ BAN_UNDO_MINUTES: '1' }).undoMinutes).toBe(10);
    expect(usersTimings({ FOODZ_TEST_TIMING: '1', BAN_UNDO_MINUTES: '1' }).undoMinutes).toBe(1);
    expect(usersTimings({ FOODZ_TEST_TIMING: '1', BAN_UNDO_MINUTES: '30' }).undoMinutes).toBe(10);
    expect(
      usersTimings({
        FOODZ_TEST_TIMING: '1',
        BAN_UNDO_MINUTES: '1',
        FOODZ_DEPLOYMENT: 'production',
      }).undoMinutes,
    ).toBe(10);
  });
});
