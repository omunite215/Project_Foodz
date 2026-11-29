import type { QueueRow, SupportBadge, SupportQueuePage } from '@/server/modules/support/schema';
import type { FullCaseView, MaskedCaseView } from './case-types';

/*
 * Staff fixtures for Storybook (story T = Fri, Nov 20, 2026, 8:20 pm, Boston): the queue's open
 * cases 501 to 507 for Morgan, the urgent badge, and case pages for a cash refund, a courier's
 * urgent report and a masked real case.
 */

export const TZ = 'America/New_York';
export const T = '2026-11-21T01:20:00.000Z';
const at = (minutes: number) => new Date(Date.parse(T) + minutes * 60_000).toISOString();

const row = (overrides: Partial<QueueRow> & Pick<QueueRow, 'caseId' | 'number'>): QueueRow => ({
  kind: 'REFUND',
  status: 'SENT',
  reasonsWords: 'Refund · Missing',
  urgent: false,
  due: { tone: 'ok', words: 'Due in 18 min', spokenWords: 'Due in 18 minutes', at: at(18) },
  orderId: '0190a000-0000-7000-8000-00000000s301',
  orderNumber: 'S3001',
  fromWords: 'Hana K.',
  askedWords: '$7.48 · cash',
  photoCount: 0,
  flags: [],
  holder: null,
  needsAdmin: false,
  customerReplied: false,
  refundFailed: null,
  sentAt: at(-25),
  masked: false,
  ...overrides,
});

export const QUEUE_ROWS: QueueRow[] = [
  row({
    caseId: 'case-502',
    number: 502,
    reasonsWords: 'Refund · Late',
    orderNumber: 'S3002',
    askedWords: '$2.64 · cash',
    due: {
      tone: 'late',
      words: 'Overdue 12 min',
      spokenWords: 'Overdue by 12 minutes',
      at: at(-12),
    },
    sentAt: at(-42),
  }),
  row({
    caseId: 'case-501',
    number: 501,
    photoCount: 2,
    flags: ['frequent-requests'],
    due: {
      tone: 'soon',
      words: 'Due soon · 5 min',
      spokenWords: 'Due soon, in 5 minutes',
      at: at(5),
    },
  }),
  row({
    caseId: 'case-503',
    number: 503,
    reasonsWords: 'Refund · Never arrived',
    fromWords: 'Jordan L.',
    askedWords: '$43.54 · card',
    holder: { name: 'Morgan Diaz', since: at(-4), idle: false },
  }),
  row({
    caseId: 'case-505',
    number: 505,
    kind: 'ABOUT_COURIER',
    reasonsWords: 'About Grace · Unsafe driving',
    fromWords: 'Grace Park',
    askedWords: null,
    due: {
      tone: 'ok',
      words: 'Due in 1 h 40 min',
      spokenWords: 'Due in 1 hour 40 minutes',
      at: at(100),
    },
  }),
  row({
    caseId: 'case-507',
    number: 507,
    kind: 'FROM_COURIER',
    reasonsWords: 'From Luis · Waited too long',
    fromWords: 'Luis Moreno',
    askedWords: null,
    needsAdmin: true,
    due: {
      tone: 'ok',
      words: 'Due in 7 h 40 min',
      spokenWords: 'Due in 7 hours 40 minutes',
      at: at(460),
    },
  }),
  row({
    caseId: 'case-512',
    number: 512,
    reasonsWords: 'Refund · Cold',
    refundFailed: { cents: 1390 },
    askedWords: '$13.90 · card',
  }),
];

export const QUEUE: SupportQueuePage = {
  asOf: T,
  query: {
    tab: 'open',
    who: 'anyone',
    flaggedCustomer: false,
    flaggedCourier: false,
    q: '',
    page: 1,
  },
  rows: QUEUE_ROWS,
  total: QUEUE_ROWS.length,
  page: 1,
  pageCount: 1,
  pageSize: 50,
  counts: { open: 6, mine: 1, admin: 1, waiting: 1, hold: 0, closed: 4 },
  kindCounts: { refund: 4, 'order-help': 0, about: 1, from: 1 },
  flaggedCouriers: 1,
};

export const MASKED_QUEUE: SupportQueuePage = {
  ...QUEUE,
  rows: QUEUE_ROWS.slice(0, 3).map((item) =>
    row({
      caseId: item.caseId,
      number: item.number,
      due: item.due,
      orderNumber: item.orderNumber,
      reasonsWords: 'Refund',
      fromWords: 'H•••',
      askedWords: null,
      photoCount: 0,
      flags: [],
      masked: true,
    }),
  ),
  total: 3,
};

export const BADGE: SupportBadge = {
  count: 6,
  urgent: [
    {
      caseId: 'case-508',
      number: 508,
      words: 'Luis reported an accident on order 1042',
      at: at(-1),
    },
  ],
};

const actions: FullCaseView['actions'] = {
  take: true,
  release: false,
  assign: false,
  decide: true,
  ask: true,
  reply: true,
  note: true,
  askAdmin: true,
  retry: false,
  creditInstead: false,
  cancelOrder: false,
  cantCancel: false,
  replyAndClose: false,
  decideReport: false,
  closeReport: false,
  addPay: false,
  readOnly: false,
  ownCase: false,
  banCustomer: false,
  banCourier: false,
};

export const REFUND_CASE: FullCaseView = {
  caseId: 'case-501',
  number: 501,
  kind: 'REFUND',
  status: 'SENT',
  urgent: false,
  due: {
    tone: 'soon',
    words: 'Due soon · 5 min',
    spokenWords: 'Due soon, in 5 minutes',
    at: at(5),
  },
  holder: null,
  needsAdmin: false,
  orderId: '0190a000-0000-7000-8000-00000000s301',
  orderNumber: 'S3001',
  masked: false,
  version: 1,
  titleWords: 'Case 501',
  outcome: null,
  request: {
    kind: 'food',
    note: 'One Kimchi was missing from the bag.',
    paidCourier: null,
    lines: [{ lineId: 'l1', words: 'Kimchi · missing', figureCents: 748 }],
  },
  report: null,
  incident: null,
  orderHelp: null,
  photos: [],
  money: {
    paidWith: 'cash',
    method: 'cash',
    paidCents: 4113,
    refundableNowCents: 4113,
    cardLabel: null,
    paymentStatus: 'PAID',
    totalCents: 4113,
    refundedCents: 0,
    creditedCents: 0,
    refund: null,
    decision: null,
    disputeWords: null,
  },
  customer: {
    userId: 'hana',
    banned: false,
    name: 'Hana Kim',
    email: 'history.customer@foodz.example',
    phone: '+16175550177',
    joinedAt: at(-60 * 24 * 60),
    accountAge: 'customer since Sep 21, 2026',
    orders90d: 12,
    paid90dCents: 41260,
    requests30d: 3,
    requests90d: 3,
    refunded90dCents: 0,
    credited90dCents: 1390,
    flags: [
      {
        kind: 'frequent-requests',
        words: '3 requests in 30 days',
        cases: [
          { caseId: 'case-480', day: 'Nov 2', outcome: 'approved, $13.90 credit' },
          { caseId: 'case-490', day: 'Nov 9', outcome: 'not approved' },
          { caseId: null, day: 'Nov 20', outcome: 'this one' },
        ],
      },
    ],
    earlier: [],
    credits: [],
  },
  courier: null,
  otherCases: [],
  messages: [],
  notes: [],
  history: [{ at: at(-25), type: 'filed', byName: null, by: 'customer', words: null }],
  actions,
  timeline: [],
  feedback: null,
  payment: null,
  handedOverBy: null,
  times: {
    promised: { from: at(-95), to: at(-85) },
    deliveredAt: at(-90),
    handover: 'code',
  },
};

export const COURIER_CASE: FullCaseView = {
  ...REFUND_CASE,
  caseId: 'case-508',
  number: 508,
  kind: 'FROM_COURIER',
  urgent: true,
  request: null,
  incident: {
    kind: 'accident',
    kindWords: 'I had an accident',
    stage: 'deliver',
    note: 'Hit a pothole, the bike is damaged.',
    kitchenWords: 'Arrived at the kitchen 7:52 pm · picked up 8:17 pm · waited 25 min',
  },
  courier: {
    partnerId: 'luis',
    userId: 'luis-user',
    banned: false,
    name: 'Luis Moreno',
    rating: 4.8,
    deliveries30d: 42,
    upheld30d: [],
    warnings30d: [],
    open: 1,
    suspended: false,
    flagged: false,
    reportsFrom: [],
  },
  actions: {
    ...actions,
    decide: false,
    ask: false,
    reply: false,
    closeReport: true,
    addPay: 'needs-admin',
  },
};

export const MASKED_CASE: MaskedCaseView = {
  caseId: 'case-501',
  number: 501,
  kind: 'REFUND',
  status: 'SENT',
  urgent: false,
  due: {
    tone: 'soon',
    words: 'Due soon · 5 min',
    spokenWords: 'Due soon, in 5 minutes',
    at: at(5),
  },
  holder: null,
  needsAdmin: false,
  orderId: '0190a000-0000-7000-8000-00000000s301',
  orderNumber: 'S3001',
  masked: true,
  version: 1,
  hidden: 'Hidden for demo staff',
  titleWords: 'Case 501',
  actions: { readOnly: true },
  timeline: [],
  feedback: null,
  payment: null,
  handedOverBy: null,
};
