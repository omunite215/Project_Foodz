import type {
  BanPreview,
  BanScreen,
  HistoryPage,
  RowActions,
  UserAccountView,
  UserRow,
  UsersPage,
} from '@/server/modules/users/schema';
import { usersQueryInput } from '@/server/modules/users/schema';

/*
 * F11's story fixtures (story.md, T = Fri, Nov 20, 2026, 8:45 pm, Boston): Mila, Sam, Theo, Ezra,
 * Grace, Diego, Noor and the demo accounts. Every word is what the server would send.
 */

export const TZ = 'America/New_York';
export const AS_OF = '2026-11-21T01:45:00.000Z';

const id = (n: number) => `0190b000-0000-7000-8000-${String(n).padStart(12, '0')}`;
export const IDS = {
  mila: id(1),
  sam: id(2),
  theo: id(3),
  ezra: id(4),
  grace: id(5),
  diego: id(6),
  noor: id(7),
  dana: id(8),
  daniel: id(9),
  order1070: id(70),
  order1071: id(71),
  order1072: id(72),
  order1073: id(73),
  order1074: id(74),
  case503: id(503),
  case501: id(501),
  case506: id(506),
  ban: id(900),
  partnerDiego: id(606),
  partnerGrace: id(605),
};

const actions = (patch: Partial<RowActions> = {}): RowActions => ({
  ban: true,
  signOut: true,
  changeRole: false,
  lift: false,
  change: false,
  cancelPending: false,
  undo: null,
  readOnly: false,
  line: null,
  ...patch,
});

const base: UserRow = {
  id: IDS.mila,
  name: 'Mila Novak',
  email: 'mila.customer@foodz.example',
  roleKind: 'customer',
  roleWords: 'Customer',
  statusKind: 'active',
  statusWords: 'Active',
  statusSpokenWords: 'Active',
  endsAt: null,
  joinedAt: '2026-10-02T16:00:00.000Z',
  joinedWords: 'Oct 2, 2026',
  lastSeenAt: AS_OF,
  lastSeenWords: 'Active now',
  activeNow: true,
  ordersCount: 6,
  deliveriesCount: null,
  casesHeld: null,
  flags: [],
  match: null,
  demo: false,
  sample: true,
  you: false,
  lastAdmin: false,
  masked: false,
  actions: actions(),
  version: 3,
};

export const ROWS: UserRow[] = [
  base,
  {
    ...base,
    id: IDS.sam,
    name: 'Sam Rivera',
    email: 'sam.rivera@foodz.example',
    statusKind: 'banned',
    statusWords: 'Banned',
    statusSpokenWords: 'Banned',
    lastSeenWords: 'Nov 12',
    lastSeenAt: '2026-11-12T20:10:00.000Z',
    activeNow: false,
    ordersCount: 2,
    actions: actions({ ban: false, signOut: false }),
  },
  {
    ...base,
    id: IDS.theo,
    name: 'Theo Grant',
    email: 'theo.grant@foodz.example',
    statusKind: 'banned',
    statusWords: 'Banned · ends in 15 min',
    statusSpokenWords: 'Banned, ends in 15 minutes',
    endsAt: '2026-11-21T02:00:00.000Z',
    lastSeenWords: 'Today',
    activeNow: false,
    ordersCount: 0,
    actions: actions({ ban: false, signOut: false }),
  },
  {
    ...base,
    id: IDS.ezra,
    name: 'Ezra Cole',
    email: 'ezra.cole@foodz.example',
    lastSeenWords: 'Yesterday',
    activeNow: false,
    ordersCount: 1,
    flags: [
      { kind: 'shared-phone', words: 'Same phone as a banned account' },
      { kind: 'shared-card', words: 'Card also used by a banned account' },
    ],
    match: { kind: 'phone', words: '(617) 555-0188' },
  },
  {
    ...base,
    id: IDS.grace,
    name: 'Grace Okafor',
    email: 'grace.partner@foodz.example',
    roleKind: 'partner-approved',
    roleWords: 'Partner · Approved',
    statusKind: 'pending',
    statusWords: 'Ban starts after order 1073',
    statusSpokenWords: 'Ban starts after order 1073',
    ordersCount: 0,
    deliveriesCount: 212,
    actions: actions({ ban: false, signOut: false, cancelPending: true }),
  },
  {
    ...base,
    id: IDS.noor,
    name: 'Noor Rahman',
    email: 'noor.support@foodz.example',
    roleKind: 'support',
    roleWords: 'Support',
    ordersCount: null,
    casesHeld: 1,
    flags: [],
    actions: actions({ changeRole: true }),
  },
  {
    ...base,
    id: IDS.dana,
    name: 'Dana Demo',
    email: 'dana.demo@foodz.example',
    demo: true,
    sample: false,
    ordersCount: 4,
    actions: actions({
      ban: false,
      signOut: false,
      line: "Demo accounts can't be banned or changed. They reset every night.",
    }),
  },
];

const query = usersQueryInput.parse({});

export const USERS_PAGE: UsersPage = {
  asOf: AS_OF,
  query,
  rows: ROWS,
  total: 1284,
  page: 1,
  pageCount: 26,
  pageSize: 50,
  counts: { all: 1284, customers: 1201, partners: 76, staff: 9, banned: 3 },
  captionWords: 'All accounts, newest first, 1,284 accounts',
  countWords: '1,284 accounts',
  emptyWords: null,
};

export const SUPPORT_PAGE: UsersPage = {
  ...USERS_PAGE,
  rows: ROWS.filter((row) => row.casesHeld === null),
  counts: { ...USERS_PAGE.counts, all: 1275, staff: null },
};

export const MASKED_PAGE: UsersPage = {
  ...USERS_PAGE,
  rows: ROWS.map((row) =>
    row.sample || row.demo ? { ...row, actions: { ...row.actions, readOnly: true } } : row,
  ).map((row, index) =>
    index % 2 === 1
      ? {
          ...row,
          name: `${row.name[0]}•••`,
          email: `${row.email[0]}•••@•••`,
          flags: null,
          match: null,
          masked: true,
          sample: false,
          actions: { ...row.actions, readOnly: true },
        }
      : { ...row, actions: { ...row.actions, readOnly: true } },
  ),
};

export const EMPTY_BANNED: UsersPage = {
  ...USERS_PAGE,
  query: { ...query, tab: 'banned' },
  rows: [],
  total: 0,
  pageCount: 1,
  counts: { ...USERS_PAGE.counts, banned: 0 },
  captionWords: 'Banned accounts, newest first, 0 accounts',
  countWords: 'No accounts',
  emptyWords: 'Nobody is banned.',
};

export const NO_MATCH: UsersPage = {
  ...USERS_PAGE,
  query: { ...query, q: 'zz' },
  rows: [],
  total: 0,
  pageCount: 1,
  countWords: 'No accounts',
  emptyWords: 'No accounts match "zz".',
};

// ------------------------------------------------------------------ the account page

const accountActions: UserAccountView['actions'] = {
  ban: true,
  lift: false,
  change: false,
  cancelPending: false,
  undo: false,
  readOnly: false,
  signOut: { devicesToday: 2, online: false, carrying: null },
  changeRole: { current: 'customer', blocked: null },
  lines: [],
};

export const MILA: UserAccountView = {
  id: IDS.mila,
  kind: 'customer',
  titleWords: 'Customer account',
  masked: false,
  demo: false,
  sample: true,
  you: false,
  version: 3,
  asOf: AS_OF,
  header: {
    name: 'Mila Novak',
    email: 'mila.customer@foodz.example',
    emailConfirmed: true,
    phoneWords: '(617) 555-0144',
    roleKind: 'customer',
    roleWords: 'Customer',
    statusKind: 'active',
    statusWords: 'Active',
    joinedWords: 'Joined Oct 2, 2026',
    lastSeenWords: 'Active now',
    activeNow: true,
    devicesToday: 2,
    devicesWords: '2 devices active today',
    twoFactor: null,
  },
  ban: null,
  overview: {
    orders: {
      delivered: 6,
      paid90dCents: 32382,
      open: [
        { orderId: IDS.order1070, number: '1070', words: 'Preparing · card $53.97' },
        { orderId: IDS.order1071, number: '1071', words: 'On its way with Omar · cash $53.97' },
      ],
      last10: [
        { orderId: id(4006), number: 'S4006', words: 'S4006 · Delivered · Nov 18, 2026 · $53.97' },
        { orderId: id(4005), number: 'S4005', words: 'S4005 · Delivered · Nov 15, 2026 · $41.13' },
      ],
    },
    support: {
      requests30d: 1,
      requests90d: 2,
      creditCents: 800,
      creditUnusable: false,
      cases: [{ caseId: IDS.case503, number: 503, words: 'Case 503' }],
    },
    ratings: { given: 2, averageGiven: 4.5, favorites: 2, setAside: false },
    deliveries: null,
    staff: null,
  },
  flags: [],
  actions: accountActions,
  stepUpRequired: true,
};

export const MILA_BANNED: UserAccountView = {
  ...MILA,
  version: 4,
  header: {
    ...MILA.header,
    statusKind: 'banned',
    statusWords: 'Banned',
    devicesToday: 0,
    devicesWords: 'Not signed in anywhere',
    lastSeenWords: 'Today',
    activeNow: false,
  },
  ban: {
    banId: IDS.ban,
    kind: 'banned',
    backfilled: false,
    sinceWords: 'Banned since Fri, Nov 20, 2026, 8:45 pm by Morgan Diaz (Support)',
    sinceSpoken: 'Friday, November 20, 2026, 8:45 pm',
    startsAt: '2026-11-21T01:43:00.000Z',
    endsAt: null,
    endsWords: 'No end date',
    reason: 'Repeated misuse of refunds or promotions',
    note: 'Five refund requests in two weeks. <img src=x onerror=alert(1)>',
    hidden: false,
    source: null,
    attempts: {
      count: 2,
      lastAt: '2026-11-21T02:02:00.000Z',
      words: 'Sign-in attempts since the ban: 2 · last at 9:02 pm',
    },
    pending: null,
    effects: [
      {
        id: 'e1',
        kind: 'sessions',
        state: 'done',
        words: 'Signed out of 2 devices',
        at: '8:45 pm',
        link: null,
      },
      {
        id: 'e2',
        kind: 'order-cancel',
        state: 'failed',
        words: "Refund for order 1070 failed. It's in the support queue.",
        at: '8:46 pm',
        link: { href: `/admin/support/${IDS.case503}`, words: 'Open case 512' },
      },
      {
        id: 'e3',
        kind: 'order-bring-back',
        state: 'done',
        words: 'Order 1071 cancelled · Omar is bringing the food back',
        at: '8:46 pm',
        link: null,
      },
      {
        id: 'e4',
        kind: 'ratings',
        state: 'pending',
        words: 'Setting aside 2 ratings…',
        at: null,
        link: null,
      },
      {
        id: 'e5',
        kind: 'email',
        state: 'pending',
        words: 'Sending the email…',
        at: null,
        link: null,
      },
    ],
    undo: { until: '2026-11-21T01:53:00.000Z' },
    lines: [],
  },
  overview: {
    ...MILA.overview,
    orders: MILA.overview.orders ? { ...MILA.overview.orders, open: [] } : null,
    support: MILA.overview.support ? { ...MILA.overview.support, creditUnusable: true } : null,
    ratings: MILA.overview.ratings ? { ...MILA.overview.ratings, setAside: true } : null,
  },
  actions: {
    ...accountActions,
    ban: false,
    lift: true,
    change: true,
    undo: true,
    signOut: null,
    changeRole: null,
  },
};

export const SAM_BACKFILLED: UserAccountView = {
  ...MILA_BANNED,
  id: IDS.sam,
  header: { ...MILA_BANNED.header, name: 'Sam Rivera', email: 'sam.rivera@foodz.example' },
  ban: MILA_BANNED.ban
    ? {
        ...MILA_BANNED.ban,
        backfilled: true,
        sinceWords: 'Banned before Nov 20, 2026 (record from before this page existed)',
        note: 'Five accounts, same card (test).',
        effects: [],
        undo: null,
        lines: ['Only an admin can lift a ban.'],
      }
    : null,
  actions: { ...MILA_BANNED.actions, lift: false, change: false, undo: false },
};

export const EZRA_FLAGGED: UserAccountView = {
  ...MILA,
  id: IDS.ezra,
  header: {
    ...MILA.header,
    name: 'Ezra Cole',
    email: 'ezra.cole@foodz.example',
    phoneWords: '(617) 555-0188',
  },
  flags: [
    {
      kind: 'shared-phone',
      sentence: 'Same phone as a banned account: Sam Rivera · banned Nov 12.',
      links: [{ userId: IDS.sam, words: 'Sam Rivera' }],
    },
    {
      kind: 'shared-card',
      sentence:
        "Card also used by a banned account: Sam Rivera · banned Nov 12. Only the card's fingerprint is compared.",
      links: [{ userId: IDS.sam, words: 'Sam Rivera' }],
    },
  ],
};

export const DIEGO: UserAccountView = {
  ...MILA,
  id: IDS.diego,
  kind: 'partner',
  titleWords: 'Partner account',
  header: {
    ...MILA.header,
    name: 'Diego Alvarez',
    email: 'diego.partner@foodz.example',
    phoneWords: '(617) 555-0161',
    roleKind: 'partner-approved',
    roleWords: 'Partner · Approved',
  },
  overview: {
    orders: { delivered: 0, paid90dCents: 0, open: [], last10: [] },
    support: { requests30d: 0, requests90d: 0, creditCents: 0, creditUnusable: false, cases: [] },
    ratings: { given: 0, averageGiven: null, favorites: 0, setAside: false },
    deliveries: {
      partnerId: IDS.partnerDiego,
      statusWords: 'Approved',
      onlineWords: 'Online now',
      doingWords: 'Offer for order 1074 on screen',
      doingOrderId: IDS.order1074,
      balance: { state: 'partnerOwes', words: 'Diego holds $142.70 in cash for Foodz' },
      deliveries: 212,
      rating: { average: 4.6, count: 31 },
      reports: {
        upheld30d: 2,
        aboutWords: 'About Diego: 2 upheld reports in 30 days',
        last: [
          { caseId: IDS.case506, words: 'Nov 20 · Case 506 · Asked for extra money · Open' },
          { caseId: IDS.case501, words: 'Nov 12 · Case 498 · Very late · Upheld' },
        ],
        from: 1,
        fromWords: 'From Diego: 1',
      },
    },
    staff: null,
  },
  actions: {
    ...accountActions,
    changeRole: null,
    signOut: { devicesToday: 1, online: true, carrying: null },
  },
};

export const GRACE_WAITING: UserAccountView = {
  ...DIEGO,
  id: IDS.grace,
  header: {
    ...DIEGO.header,
    name: 'Grace Okafor',
    email: 'grace.partner@foodz.example',
    statusKind: 'pending',
    statusWords: 'Ban starts after order 1073',
  },
  ban: {
    banId: IDS.ban,
    kind: 'pending',
    backfilled: false,
    sinceWords: 'Set Fri, Nov 20, 2026, 8:46 pm by Foodz Admin (Admin)',
    sinceSpoken: 'Friday, November 20, 2026, 8:46 pm',
    startsAt: null,
    endsAt: null,
    endsWords: 'No end date',
    reason: 'Unsafe driving',
    note: 'Case 506',
    hidden: false,
    source: { caseId: IDS.case506, number: 506 },
    attempts: { count: 0, lastAt: null, words: 'No sign-in attempts since the ban.' },
    pending: {
      orderId: IDS.order1073,
      number: '1073',
      capAt: '2026-11-21T03:17:00.000Z',
      capWords: '10:17 pm',
      lines: [
        'No new offers',
        "Can't go online again",
        'Starts when order 1073 ends, or at 10:17 pm',
      ],
    },
    effects: [],
    undo: null,
    lines: [],
  },
  overview: {
    ...DIEGO.overview,
    deliveries: DIEGO.overview.deliveries
      ? {
          ...DIEGO.overview.deliveries,
          partnerId: IDS.partnerGrace,
          doingWords: 'Carrying order 1073 · picked up 8:31 pm',
          doingOrderId: IDS.order1073,
          balance: { state: 'square', words: 'All square' },
        }
      : null,
  },
  actions: { ...DIEGO.actions, ban: false, cancelPending: true, signOut: null },
};

export const NOOR: UserAccountView = {
  ...MILA,
  id: IDS.noor,
  kind: 'staff',
  titleWords: 'Staff account',
  sample: false,
  header: {
    ...MILA.header,
    name: 'Noor Rahman',
    email: 'noor.support@foodz.example',
    phoneWords: null,
    roleKind: 'support',
    roleWords: 'Support',
    twoFactor: true,
  },
  overview: {
    orders: null,
    support: null,
    ratings: null,
    deliveries: null,
    staff: {
      roleWords: 'Support',
      roleKept: false,
      twoFactorWords: 'On',
      cases: [{ caseId: IDS.case501, number: 501 }],
    },
  },
  actions: { ...accountActions, changeRole: { current: 'support', blocked: null } },
};

export const MASKED_ACCOUNT: UserAccountView = {
  ...MILA_BANNED,
  masked: true,
  sample: false,
  header: { ...MILA_BANNED.header, name: 'M•••', email: 'm•••@•••', phoneWords: null },
  ban: MILA_BANNED.ban
    ? {
        ...MILA_BANNED.ban,
        hidden: true,
        reason: null,
        note: null,
        sinceWords: 'Banned since Fri, Nov 20, 2026, 8:45 pm by Foodz staff',
        effects: MILA_BANNED.ban.effects.map((effect) => ({ ...effect, link: null })),
        undo: null,
      }
    : null,
  overview: {
    ...MILA_BANNED.overview,
    orders: { delivered: 6, paid90dCents: null, open: [], last10: [] },
    support: { requests30d: 1, requests90d: 2, creditCents: null, creditUnusable: true, cases: [] },
  },
  flags: null,
  actions: { ...MILA_BANNED.actions, readOnly: true },
};

export const OWN_ACCOUNT: UserAccountView = {
  ...NOOR,
  id: IDS.daniel,
  you: true,
  header: { ...NOOR.header, name: 'Daniel Okafor', roleKind: 'admin', roleWords: 'Admin' },
  actions: {
    ...accountActions,
    ban: false,
    signOut: null,
    changeRole: null,
    lines: ["You can't ban your own account."],
  },
};

export const HISTORY: HistoryPage = {
  entries: [
    {
      id: 'h1',
      at: '2026-11-21T02:02:00.000Z',
      dayKey: '2026-11-20',
      dayWords: 'Fri, Nov 20, 2026',
      timeWords: '9:02 pm',
      kind: 'sign-in-attempts',
      sentence: '2 sign-in attempts while banned · last at 9:02 pm',
      details: [],
      hidden: false,
    },
    {
      id: 'h2',
      at: '2026-11-21T01:45:00.000Z',
      dayKey: '2026-11-20',
      dayWords: 'Fri, Nov 20, 2026',
      timeWords: '8:45 pm',
      kind: 'banned',
      sentence: 'Banned by Morgan Diaz (Support)',
      details: [
        'Reason Mila sees: Repeated misuse of refunds or promotions',
        'Note for staff: Five refund requests in two weeks.',
        'No end date',
      ],
      hidden: false,
    },
    {
      id: 'h3',
      at: '2026-11-12T20:00:00.000Z',
      dayKey: '2026-11-12',
      dayWords: 'Thu, Nov 12, 2026',
      timeWords: '3:00 pm',
      kind: 'signed-out-everywhere',
      sentence: 'Signed out of all devices by Noor Rahman (Support)',
      details: [],
      hidden: false,
    },
  ],
  nextCursor: null,
};

// ------------------------------------------------------------------ the ban preview

const PRESETS: BanPreview['presets'] = [
  { key: 'abusive', words: 'Abusive or threatening behaviour' },
  { key: 'refund-misuse', words: 'Repeated misuse of refunds or promotions' },
  { key: 'payment-fraud', words: 'Payment fraud or chargebacks' },
  { key: 'unsafe', words: 'Unsafe or illegal behaviour' },
  { key: 'terms', words: 'Breaking our Terms' },
];

export const PREVIEW_MILA: BanPreview = {
  userId: IDS.mila,
  name: 'Mila Novak',
  firstName: 'Mila',
  idempotencyKey: id(1000),
  version: 3,
  previewToken: 'a'.repeat(64),
  stepUpRequired: true,
  lines: [
    {
      kind: 'sessions',
      icon: 'LogOut',
      words: 'Mila will be signed out on every device at once (2 devices active today).',
    },
    {
      kind: 'credit',
      icon: 'Ticket',
      words: "Mila's $8.00 store credit stays on the account but can't be used during the ban.",
    },
    { kind: 'ratings', icon: 'Star', words: "Mila's 2 ratings stop counting during the ban." },
    {
      kind: 'cases-filed',
      icon: 'LifeBuoy',
      words: "Mila's open request (case 503) stays in the queue, tagged Account banned.",
    },
    { kind: 'email', icon: 'Mail', words: "We'll email Mila." },
  ],
  orders: [
    {
      orderId: IDS.order1070,
      number: '1070',
      status: 'PREPARING',
      headWords: 'Order 1070 · Preparing · card $53.97',
      choices: ['cancel', 'finish'],
      cancelWords: "We'll cancel it and refund $53.97 to Visa •••• 4242 in full.",
      finishWords:
        "The kitchen and the courier carry on. Mila can't see the delivery code, so the courier will call Foodz Kitchen at the door and staff confirm the hand-over.",
      isNew: false,
    },
    {
      orderId: IDS.order1071,
      number: '1071',
      status: 'PICKED_UP',
      headWords: 'Order 1071 · On its way with Omar · cash $53.97',
      choices: ['cancel', 'finish'],
      cancelWords:
        'Omar will be asked to bring the food back to Foodz Kitchen. Omar is paid as for any delivery cancelled after pickup.',
      finishWords:
        "The kitchen and Omar carry on. Mila can't see the delivery code, so Omar will call Foodz Kitchen at the door and staff confirm the hand-over.",
      isNew: false,
    },
  ],
  unpaid: [
    {
      orderId: IDS.order1072,
      number: '1072',
      status: 'PENDING_PAYMENT',
      words:
        'Order 1072 · Waiting for payment · card. It will be cancelled. A payment that still comes through is refunded automatically.',
    },
  ],
  carrying: null,
  partnerHint: false,
  presets: PRESETS,
  defaults: { reason: null, note: null },
  limits: { minEndsAt: '2026-11-21T02:45:00.000Z', maxEndsAt: '2028-11-21T01:45:00.000Z' },
};

export const PREVIEW_GRACE: BanPreview = {
  ...PREVIEW_MILA,
  userId: IDS.grace,
  name: 'Grace Okafor',
  firstName: 'Grace',
  stepUpRequired: false,
  lines: [
    { kind: 'sessions', icon: 'LogOut', words: 'Grace stays signed in for order 1073 only.' },
    { kind: 'courier-money', icon: 'Wallet', words: 'Foodz owes Grace $67.05 and still pays it.' },
    { kind: 'partner-status', icon: 'Bike', words: "Grace's partner status stays Approved." },
    { kind: 'email', icon: 'Mail', words: "We'll email Grace." },
  ],
  orders: [],
  unpaid: [],
  carrying: {
    deliveryId: id(7300),
    orderId: IDS.order1073,
    number: '1073',
    pickedUpWords: 'Grace is carrying order 1073 (picked up 8:31 pm).',
    capAt: '2026-11-21T03:17:00.000Z',
    capAtWords: '10:17 pm',
    afterWords:
      "Grace finishes order 1073 first. Grace gets no new offers and can't go online again. The ban starts the moment the order is delivered or cancelled, or at 10:17 pm at the latest.",
    nowWords:
      "Grace is signed out at once and can't enter the customer's code. You'll need to call Grace and finish order 1073 from its page.",
    sessionWordsAfter: 'Grace stays signed in for order 1073 only.',
    sessionWordsNow: 'Grace will be signed out on every device at once.',
    footerAfter: 'The ban starts when order 1073 ends, at 10:17 pm at the latest.',
  },
  partnerHint: true,
};

// ------------------------------------------------------------------ the person's screens

export const BAN_SCREEN: BanScreen = {
  kind: 'customer',
  since: '2026-11-21T01:45:00.000Z',
  until: '2026-11-28T01:45:00.000Z',
  reason: 'Repeated misuse of refunds or promotions',
  sinceWords: 'Fri, Nov 20, 2026, 8:45 pm',
  sinceSpoken: 'Friday, November 20, 2026, 8:45 pm',
  untilWords: 'Fri, Nov 27, 2026, 8:45 pm',
  untilSpoken: 'Friday, November 27, 2026, 8:45 pm',
};

export const BAN_SCREEN_OPEN: BanScreen = {
  ...BAN_SCREEN,
  until: null,
  reason: null,
  untilWords: 'No end date',
  untilSpoken: 'No end date',
};

export const STORE_PHONE = { display: '(617) 555-0142', tel: '+16175550142' };

/** A small QR-like grid for the setup story (not a real code). */
export const QR_GRID: boolean[][] = Array.from({ length: 25 }, (_, y) =>
  Array.from({ length: 25 }, (_, x) => {
    const finder = (cx: number, cy: number) =>
      x >= cx &&
      x < cx + 7 &&
      y >= cy &&
      y < cy + 7 &&
      !(
        x > cx &&
        x < cx + 6 &&
        y > cy &&
        y < cy + 6 &&
        !(x > cx + 1 && x < cx + 5 && y > cy + 1 && y < cy + 5)
      );
    return finder(0, 0) || finder(18, 0) || finder(0, 18) || (x * 7 + y * 13) % 5 === 0;
  }),
);
