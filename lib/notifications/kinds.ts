import type { CategoryKey, Rule } from './categories';

/*
 * F17 §1.1: one fixed map from a notice's `type` to everything a path needs to decide. Every
 * type passed to notify() today is here (a unit test scans the call sites), plus the two
 * email-only kinds that can be unsubscribed from. Categories are never worked out from a
 * prefix: `order.rate-reminder` can be switched off, `order.cancelled` can't.
 */

export type Audience = 'customer' | 'partner' | 'staff' | 'account';
export type StaffKindRole = 'kitchen' | 'support' | 'content_editor' | 'admin';
export type IconKey =
  | 'order'
  | 'refund'
  | 'help'
  | 'star'
  | 'offer'
  | 'partner'
  | 'money'
  | 'support'
  | 'case'
  | 'statement'
  | 'general';

/** The lists a token can turn off (`lib/notifications/unsubscribe-lists.ts`). */
export type UnsubscribeList = 'offers' | 'statement' | 'warnings';

export interface KindRule {
  audience: Audience;
  category: CategoryKey;
  /** A saved notice. */
  app: Rule;
  /** An email (`switch`: the category's email switch decides, rechecked at send time). */
  email: Rule;
  /** Sent because the person just asked (verify, reset): never suppressed. */
  askedFor?: boolean;
  /** Still sent to a suspended account (F11's ban emails). */
  toBanned?: boolean;
  /** Staff kinds: the roles that may hold them. */
  roles?: readonly StaffKindRole[];
  /** The one-click list its emails carry (every email deliverEmail sends has one). */
  unsubscribe?: UnsubscribeList;
  icon: IconKey;
}

const orderStep = {
  audience: 'customer',
  category: 'orders',
  app: 'always',
  email: 'never',
  icon: 'order',
} as const;
const orderEmail = {
  audience: 'customer',
  category: 'orders',
  app: 'always',
  email: 'always',
  icon: 'order',
} as const;
const refund = {
  audience: 'customer',
  category: 'refunds',
  app: 'always',
  email: 'always',
  icon: 'refund',
} as const;
const help = {
  audience: 'customer',
  category: 'help',
  app: 'always',
  email: 'always',
  icon: 'help',
} as const;
const partnerAccount = {
  audience: 'partner',
  category: 'partner-account',
  app: 'always',
  email: 'always',
  icon: 'partner',
} as const;
const partnerOffline = {
  audience: 'partner',
  category: 'partner-account',
  app: 'always',
  email: 'never',
  icon: 'partner',
} as const;
const staffCase = {
  audience: 'staff',
  category: 'cases',
  app: 'always',
  email: 'never',
  roles: ['support', 'admin'],
  icon: 'case',
} as const;

export const KINDS = {
  'order.accepted': orderStep,
  'order.ready': orderStep,
  'order.picked-up': orderStep,
  'order.almost-here': orderStep,
  'order.courier-at-door': orderStep,
  'order.delivered': orderStep,
  'order.cancelled': orderEmail,
  'order.receipt': orderEmail,
  'order.receipt-late': orderEmail,
  'order.refunded': refund,
  'order.late-refund': refund,
  'order.mismatch-refund': refund,
  'order.rate-reminder': {
    audience: 'customer',
    category: 'rating-reminders',
    app: 'switch',
    email: 'never',
    icon: 'star',
  },
  'help.answered': help,
  'help.more-info': help,
  'help.reminder': help,
  'help.decided': help,
  'help.credit-instead': help,
  'help.report-reviewed': help,
  'credit.removed': refund,
  'offers.email': {
    audience: 'customer',
    category: 'offers',
    app: 'never',
    email: 'switch',
    unsubscribe: 'offers',
    icon: 'offer',
  },
  'partner.application-received': partnerAccount,
  'partner.sent-back': partnerAccount,
  'partner.approved': partnerAccount,
  'partner.rejected': partnerAccount,
  'partner.reopened': partnerAccount,
  'partner.suspended': partnerAccount,
  'partner.reinstated': partnerAccount,
  'partner.offline-no-location': partnerOffline,
  'partner.offline-kitchen-closed': partnerOffline,
  'partner.offline-missed-offers': partnerOffline,
  'earnings.cash-recorded': {
    audience: 'partner',
    category: 'money',
    app: 'always',
    email: 'always',
    icon: 'money',
  },
  'earnings.payout-recorded': {
    audience: 'partner',
    category: 'money',
    app: 'always',
    email: 'always',
    icon: 'money',
  },
  'earnings.adjusted': {
    audience: 'partner',
    category: 'money',
    app: 'always',
    email: 'never',
    icon: 'money',
  },
  'support.report-closed': {
    audience: 'partner',
    category: 'support',
    app: 'always',
    email: 'never',
    icon: 'support',
  },
  // Its email goes through deliverEmail with a one-click unsubscribe, so the partner can turn
  // warning emails off; the warning itself always reaches his inbox.
  'support.warning': {
    audience: 'partner',
    category: 'support',
    app: 'always',
    email: 'switch',
    unsubscribe: 'warnings',
    icon: 'support',
  },
  'partner.weekly-statement': {
    audience: 'partner',
    category: 'weekly-statement',
    app: 'never',
    email: 'switch',
    unsubscribe: 'statement',
    icon: 'statement',
  },
  'support.assigned': staffCase,
  'support.taken-over': staffCase,
} as const satisfies Record<string, KindRule>;

export type KindType = keyof typeof KINDS;
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the map's own keys
export const KIND_TYPES = Object.keys(KINDS) as KindType[];

export const isKindType = (type: string): type is KindType => Object.hasOwn(KINDS, type);

/** A stored type that isn't in the map shows as a plain notice that counts as "always" (S2.9). */
const UNKNOWN: KindRule = {
  audience: 'customer',
  category: 'general',
  app: 'always',
  email: 'never',
  icon: 'general',
};

export function kindOf(type: string): KindRule {
  return isKindType(type) ? KINDS[type] : UNKNOWN;
}

/** F6's pending screen and the partner notices act on these types without reading text. */
export function partnerNoticeTypes(): KindType[] {
  return KIND_TYPES.filter(
    (type) => KINDS[type].audience === 'partner' && KINDS[type].app !== 'never',
  );
}
