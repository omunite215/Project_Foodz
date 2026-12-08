import { z } from 'zod';
import type { Role } from '@/server/auth/roles';
import { stepUpInput } from '@/server/modules/staff/schema';
import { plainText } from '@/server/modules/support/schema';

/*
 * F11: the user list, the account page, bans with a reason and an end date, staff's sign-out
 * everywhere and role changes (contract §1–§11). Inputs are strict; the session decides who is
 * acting; every figure, end instant and word comes from the server.
 */

// ------------------------------------------------------------------ the record

export type BanState = 'PENDING' | 'ACTIVE' | 'ENDED';
export type HowEnded = 'LIFTED' | 'EXPIRED' | 'UNDONE' | 'CANCELLED_BEFORE_START';
export type BanSource = 'account' | 'list' | 'case';

export const BAN_EFFECT_KINDS = [
  'sessions',
  'realtime',
  'courier-offline',
  'offer-withdrawn',
  'delivery-released',
  'carried-now',
  'order-cancel',
  'order-bring-back',
  'order-unpaid',
  'order-finish',
  'cases-released',
  'ratings',
  'flags',
  'late-orders',
  'email',
] as const;
export type BanEffectKind = (typeof BAN_EFFECT_KINDS)[number];
export type EffectState = 'pending' | 'done' | 'failed' | 'skipped';

export const HISTORY_KINDS = [
  'banned',
  'ban-pending',
  'ban-started',
  'ban-undone',
  'ban-lifted',
  'ban-expired',
  'ban-cancelled',
  'ban-ends-changed',
  'ban-reason-changed',
  'role-changed',
  'signed-out-everywhere',
  'sign-in-attempts',
] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];

// ------------------------------------------------------------------ limits and words

export const USERS_LIMITS = {
  reasonMax: 500,
  noteMax: 500,
  pageSize: 50,
  historyPageSize: 50,
  /** A99.3: the database stops the 21st ban an account makes in an hour; the 6th raises an alert. */
  banAlertAt: 6,
  banStopAt: 21,
  /** A86.4: a search needs two characters (an id, phone or order number matches whole). */
  searchMin: 2,
  searchMax: 100,
  /** U22: "Active now" within 5 minutes; last seen is written at most this often. */
  activeNowMinutes: 5,
} as const;

/** A88.1 presets (design conflict 5, lead): never naming couriers or staff. */
export const BAN_PRESETS = {
  abusive: 'Abusive or threatening behaviour',
  'refund-misuse': 'Repeated misuse of refunds or promotions',
  'payment-fraud': 'Payment fraud or chargebacks',
  unsafe: 'Unsafe or illegal behaviour',
  terms: 'Breaking our Terms',
} as const;
export type BanPreset = keyof typeof BAN_PRESETS;
export const BAN_PRESET_KEYS = [
  'abusive',
  'refund-misuse',
  'payment-fraud',
  'unsafe',
  'terms',
] as const satisfies readonly BanPreset[];

export const isEffectKind = (value: string): value is BanEffectKind =>
  (BAN_EFFECT_KINDS as readonly string[]).includes(value);
export const isHistoryKind = (value: string): value is HistoryKind =>
  (HISTORY_KINDS as readonly string[]).includes(value);

export const STAFF_ROLE_CHOICES = [
  'customer',
  'kitchen',
  'support',
  'content_editor',
  'admin',
] as const;
export type RoleChoice = (typeof STAFF_ROLE_CHOICES)[number];

// ------------------------------------------------------------------ inputs

const isoDate = z.iso.date();
const version = z.int().min(0);
const accountRef = { userId: z.uuid(), expectedVersion: version };
const banRef = { banId: z.uuid(), expectedVersion: version };

export const USERS_FIELD_ERRORS = {
  finishNote: (number: string) => `Add a note about why order ${number} can finish.`,
  reasonLong: 'Keep the reason under 500 characters.',
  noteLong: 'Keep the note under 500 characters.',
  endSoon: 'Choose a time at least an hour from now.',
  endFar: 'Choose a date within 2 years.',
  endPast: 'To end it now, use Lift ban.',
  reportDetails: "Leave out the customer's name and the order number.",
  nothingChanged: 'Change the end date or the reason first.',
} as const;

/** A88.1: no end date, 24 hours, 7 days, 30 days, or a date and time in store time. */
export const banDuration = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }).strict(),
  z
    .object({
      kind: z.literal('for'),
      hours: z.union([z.literal(24), z.literal(168), z.literal(720)]),
    })
    .strict(),
  z
    .object({
      kind: z.literal('until'),
      date: isoDate,
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    })
    .strict(),
]);
export type BanDuration = z.infer<typeof banDuration>;

const reasonText = plainText(USERS_LIMITS.reasonMax);
const noteText = plainText(USERS_LIMITS.noteMax);

export const orderChoiceInput = z
  .object({ orderId: z.uuid(), choice: z.enum(['cancel', 'finish']), note: noteText.optional() })
  .strict();

export const previewBanInput = z
  .object({ userId: z.uuid(), startAfterDelivery: z.boolean().optional() })
  .strict();

export const banUserInput = z
  .object({
    ...accountRef,
    idempotencyKey: z.uuid(),
    previewToken: z.string().regex(/^[0-9a-f]{64}$/),
    reason: reasonText.optional(),
    staffNote: noteText.optional(),
    duration: banDuration,
    orderChoices: z.array(orderChoiceInput).max(20).default([]),
    startAfterDelivery: z.boolean().optional(),
    source: z.object({ caseId: z.uuid() }).strict().optional(),
    from: z.enum(['account', 'list']).default('account'),
    /** The orders the preview showed, so a refusal can say what changed (A88.2). */
    seen: z
      .array(z.object({ orderId: z.uuid(), status: z.string().max(20) }).strict())
      .max(30)
      .default([]),
    stepUp: stepUpInput.optional(),
  })
  .strict();
export type BanUserInput = z.output<typeof banUserInput>;

export const undoBanInput = z.object(banRef).strict();
export const cancelPendingBanInput = z.object(banRef).strict();
export const liftBanInput = z
  .object({ ...banRef, note: noteText.optional(), stepUp: stepUpInput.optional() })
  .strict();
export const changeBanInput = z
  .object({
    ...banRef,
    reason: z.union([reasonText, z.null()]).optional(),
    duration: banDuration,
    note: noteText.optional(),
    stepUp: stepUpInput.optional(),
  })
  .strict();
export const signOutEverywhereInput = z
  .object({ ...accountRef, idempotencyKey: z.uuid() })
  .strict();
export const changeRoleInput = z
  .object({
    ...accountRef,
    idempotencyKey: z.uuid(),
    role: z.enum(STAFF_ROLE_CHOICES),
    stepUp: stepUpInput.optional(),
  })
  .strict();
export const userAccountInput = z.object({ userId: z.uuid() }).strict();
export const userHistoryInput = z
  .object({ userId: z.uuid(), cursor: z.string().max(200).optional() })
  .strict();

// ------------------------------------------------------------------ the list (A86)

export const USER_TABS = ['all', 'customers', 'partners', 'staff', 'banned'] as const;
export type UserTab = (typeof USER_TABS)[number];
export const ROLE_FILTERS = [
  'customer',
  'applicant',
  'partner',
  'kitchen',
  'support',
  'content_editor',
  'admin',
] as const;
export const STATUS_FILTERS = [
  'any',
  'active',
  'banned',
  'ban-ends-7d',
  'ban-pending',
  'unconfirmed',
] as const;
export const USER_FLAGS = [
  'frequent-requests',
  'upheld-reports',
  'plate-used',
  'id-used',
  'shared-phone',
  'shared-card',
  'no-two-factor',
] as const;
export type UserFlag = (typeof USER_FLAGS)[number];
export const USER_SORTS = ['joined', 'seen', 'orders', 'name'] as const;

// oxlint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROL = /[\u0000-\u001F\u007F]/g;

/** Search text: trimmed, control characters removed, at most 100 characters. */
export const searchTerm = (value: string) =>
  value.replaceAll(CONTROL, ' ').trim().slice(0, USERS_LIMITS.searchMax);

const many = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .union([z.enum(values), z.array(z.enum(values))])
    .transform((value) => (Array.isArray(value) ? value : [value]));

export const usersQueryInput = z
  .object({
    tab: z.enum(USER_TABS).default('all').catch('all'),
    q: z.string().default('').catch('').transform(searchTerm),
    role: many(ROLE_FILTERS).default([]).catch([]),
    status: z.enum(STATUS_FILTERS).default('any').catch('any'),
    flag: many(USER_FLAGS).default([]).catch([]),
    joinedFrom: isoDate.optional().catch(undefined),
    joinedTo: isoDate.optional().catch(undefined),
    seen: z.enum(['any', 'active-7d', 'idle-90d']).default('any').catch('any'),
    sort: z.enum(USER_SORTS).default('joined').catch('joined'),
    dir: z.enum(['asc', 'desc']).default('desc').catch('desc'),
    page: z.coerce.number().int().min(1).max(1000).default(1).catch(1),
  })
  .strict();
export type UsersQuery = z.output<typeof usersQueryInput>;

/** The list's address (`?tab=banned&flag=shared-phone`) as a query; unknown keys are dropped. */
export function usersQueryFromSearch(
  search: Record<string, string | string[] | undefined>,
): UsersQuery {
  const pick: Record<string, unknown> = {};
  for (const key of [
    'tab',
    'q',
    'role',
    'status',
    'flag',
    'joinedFrom',
    'joinedTo',
    'seen',
    'sort',
    'dir',
    'page',
  ]) {
    if (search[key] !== undefined) pick[key] = search[key];
  }
  if (search.tfa === 'off') {
    const flags = Array.isArray(pick.flag) ? pick.flag : pick.flag ? [pick.flag] : [];
    pick.flag = [...flags, 'no-two-factor'];
  }
  return usersQueryInput.parse(pick);
}

// ------------------------------------------------------------------ DTOs

export type RoleKind =
  | 'customer'
  | 'applicant'
  | 'partner-approved'
  | 'partner-suspended'
  | 'kitchen'
  | 'support'
  | 'content-editor'
  | 'admin';
export type StatusKind = 'active' | 'unconfirmed' | 'banned' | 'pending';

export interface RowActions {
  ban: boolean;
  signOut: boolean;
  changeRole: boolean;
  lift: boolean;
  change: boolean;
  cancelPending: boolean;
  undo: { banId: string; until: string } | null;
  /** The demo admin: every action drawn, disabled. */
  readOnly: boolean;
  /** Design 1.7's label for your own row, a demo account or the last admin. */
  line: string | null;
}

export interface UserRow {
  id: string;
  name: string;
  email: string;
  roleKind: RoleKind;
  roleWords: string;
  statusKind: StatusKind;
  statusWords: string;
  statusSpokenWords: string;
  endsAt: string | null;
  joinedAt: string;
  joinedWords: string;
  lastSeenAt: string | null;
  lastSeenWords: string;
  activeNow: boolean;
  ordersCount: number | null;
  deliveriesCount: number | null;
  casesHeld: number | null;
  /** Null: hidden for demo staff. */
  flags: { kind: UserFlag; words: string }[] | null;
  match: { kind: 'order' | 'phone' | 'id'; words: string } | null;
  demo: boolean;
  sample: boolean;
  you: boolean;
  lastAdmin: boolean;
  masked: boolean;
  actions: RowActions;
  version: number;
}

export interface UsersPage {
  asOf: string;
  query: UsersQuery;
  rows: UserRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  counts: {
    all: number;
    customers: number;
    partners: number;
    staff: number | null;
    banned: number;
  };
  captionWords: string;
  countWords: string;
  /** A86.7: the empty state's words when nothing matched. */
  emptyWords: string | null;
}

export interface BanEffectLine {
  id: string;
  kind: BanEffectKind;
  state: 'pending' | 'done' | 'failed';
  words: string;
  at: string | null;
  link: { href: string; words: string } | null;
}

export interface BanPanel {
  banId: string;
  kind: 'banned' | 'pending';
  backfilled: boolean;
  sinceWords: string;
  sinceSpoken: string;
  startsAt: string | null;
  endsAt: string | null;
  endsWords: string;
  reason: string | null;
  note: string | null;
  /** Demo staff on a real person: texts read "Hidden for demo staff". */
  hidden: boolean;
  source: { caseId: string; number: number } | null;
  attempts: { count: number; lastAt: string | null; words: string };
  pending: {
    orderId: string;
    number: string;
    capAt: string;
    capWords: string;
    lines: string[];
  } | null;
  effects: BanEffectLine[];
  /** Only for whoever banned, within the window. */
  undo: { until: string } | null;
  lines: string[];
}

export interface AccountActions {
  ban: boolean;
  lift: boolean;
  change: boolean;
  cancelPending: boolean;
  undo: boolean;
  readOnly: boolean;
  signOut: {
    devicesToday: number;
    online: boolean;
    carrying: { orderNumber: string } | null;
  } | null;
  changeRole: { current: RoleChoice; blocked: string | null } | null;
  lines: string[];
}

export interface UserAccountView {
  id: string;
  kind: 'customer' | 'applicant' | 'partner' | 'staff';
  titleWords: string;
  masked: boolean;
  demo: boolean;
  sample: boolean;
  you: boolean;
  version: number;
  asOf: string;
  header: {
    name: string;
    email: string | null;
    emailConfirmed: boolean;
    phoneWords: string | null;
    roleKind: RoleKind;
    roleWords: string;
    statusKind: StatusKind;
    statusWords: string;
    joinedWords: string;
    lastSeenWords: string;
    activeNow: boolean;
    devicesToday: number;
    devicesWords: string;
    twoFactor: boolean | null;
  };
  ban: BanPanel | null;
  overview: {
    orders: {
      delivered: number;
      paid90dCents: number | null;
      open: { orderId: string; number: string; words: string }[];
      last10: { orderId: string; number: string; words: string }[];
    } | null;
    support: {
      requests30d: number;
      requests90d: number;
      creditCents: number | null;
      creditUnusable: boolean;
      cases: { caseId: string; number: number; words: string }[];
    } | null;
    ratings: {
      given: number;
      averageGiven: number | null;
      favorites: number;
      setAside: boolean;
    } | null;
    deliveries: {
      partnerId: string;
      statusWords: string;
      onlineWords: string;
      doingWords: string | null;
      doingOrderId: string | null;
      balance: { state: 'foodzOwes' | 'partnerOwes' | 'square'; words: string } | null;
      deliveries: number;
      /** A87.3: "4.6 · 31" (F9's rating); null before any rating. */
      rating: { average: number; count: number } | null;
      /** A87.3: F10's reports about and from the courier; lists empty for demo staff. */
      reports: {
        upheld30d: number;
        aboutWords: string;
        last: { caseId: string; words: string }[];
        from: number;
        fromWords: string;
      };
    } | null;
    staff: {
      roleWords: string;
      roleKept: boolean;
      twoFactorWords: string;
      cases: { caseId: string; number: number }[];
    } | null;
  };
  flags: { kind: UserFlag; sentence: string; links: { userId: string; words: string }[] }[] | null;
  actions: AccountActions;
  stepUpRequired: boolean;
}

export type PreviewLineKind =
  | 'sessions'
  | 'courier-online'
  | 'courier-offer'
  | 'courier-before-pickup'
  | 'courier-money'
  | 'partner-status'
  | 'credit'
  | 'ratings'
  | 'cases-filed'
  | 'staff-signed-in'
  | 'staff-cases'
  | 'staff-role'
  | 'email';

export interface BanPreview {
  userId: string;
  name: string;
  firstName: string;
  idempotencyKey: string;
  version: number;
  previewToken: string;
  stepUpRequired: boolean;
  lines: { kind: PreviewLineKind; icon: string; words: string }[];
  orders: {
    orderId: string;
    number: string;
    status: string;
    headWords: string;
    choices: ('cancel' | 'finish')[];
    cancelWords: string;
    finishWords: string;
    isNew: boolean;
  }[];
  unpaid: { orderId: string; number: string; status: string; words: string }[];
  carrying: {
    deliveryId: string;
    orderId: string;
    number: string;
    pickedUpWords: string;
    capAt: string;
    capAtWords: string;
    afterWords: string;
    nowWords: string;
    sessionWordsAfter: string;
    sessionWordsNow: string;
    footerAfter: string;
  } | null;
  partnerHint: boolean;
  presets: { key: BanPreset; words: string }[];
  defaults: { reason: string | null; note: string | null };
  limits: { minEndsAt: string; maxEndsAt: string };
}

export interface BanResult {
  banId: string;
  state: 'ACTIVE' | 'PENDING';
  version: number;
  undoUntil: string;
  noticeWords: string;
  replayed: boolean;
}

export interface EndResult {
  banId: string;
  version: number;
  noticeWords: string;
}

export interface HistoryEntry {
  id: string;
  at: string;
  dayKey: string;
  dayWords: string;
  timeWords: string;
  kind: HistoryKind;
  sentence: string;
  details: string[];
  hidden: boolean;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  nextCursor: string | null;
}

/** S1.2: the ban screen's lines; only after the right password or Google's own proof. */
export interface BanScreen {
  kind: 'customer' | 'partner' | 'staff';
  since: string;
  until: string | null;
  reason: string | null;
  sinceWords: string;
  sinceSpoken: string;
  untilWords: string;
  untilSpoken: string;
}

export const banScreenKind = (role: Role): BanScreen['kind'] =>
  role === 'partner' ? 'partner' : role === 'customer' ? 'customer' : 'staff';
