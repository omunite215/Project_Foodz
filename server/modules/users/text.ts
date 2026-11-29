import { formatPrice, plural } from '@/lib/format';
import { isRole, type Role } from '@/server/auth/roles';
import { type BanScreen, banScreenKind } from './schema';
import type {
  BanEffectKind,
  EffectState,
  HistoryKind,
  RoleKind,
  StatusKind,
  UserFlag,
} from './schema';

/*
 * Every word F11's screens and emails take from the server (design 0, 1–8). Staff copy uses names,
 * never "he" or "she"; customers and couriers read "you" and "Foodz support", never a staff name;
 * nothing here ever says "ban" to a customer, a courier or the kitchen.
 */

// ------------------------------------------------------------------ dates (B9)

/**
 * A timestamp from a database function's JSON: `timestamp(3)` columns arrive without a zone
 * ("2026-11-28T21:22:31.123") and are UTC (B9). `new Date()` would read them as the server's
 * local time, five hours late on a Boston machine (review S2).
 */
export function utcInstant(value: string | Date): Date {
  if (value instanceof Date) return value;
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(value);
  return new Date(zoned ? value : `${value}Z`);
}

const parts = (iso: Date | string, timeZone: string, options: Intl.DateTimeFormatOptions) =>
  new Date(iso).toLocaleString('en-US', { timeZone, ...options });

/** "8:45 pm" */
export function clockWords(iso: Date | string, timeZone: string): string {
  return parts(iso, timeZone, { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
}

/** "Fri, Nov 20, 2026, 8:45 pm" and its spoken twin "Friday, November 20, 2026, 8:45 pm". */
export function dateTimeWords(
  iso: Date | string,
  timeZone: string,
): { words: string; spoken: string } {
  const day = parts(iso, timeZone, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const spokenDay = parts(iso, timeZone, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  const clock = clockWords(iso, timeZone);
  return { words: `${day}, ${clock}`, spoken: `${spokenDay}, ${clock}` };
}

/** "Oct 2, 2026" */
export const dateWords = (iso: Date | string, timeZone: string) =>
  parts(iso, timeZone, { month: 'short', day: 'numeric', year: 'numeric' });

/** "Fri, Nov 20, 2026" (history day headings). */
export const dayWords = (iso: Date | string, timeZone: string) =>
  parts(iso, timeZone, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** The store's calendar day of an instant, "2026-11-20". */
export const dayKey = (iso: Date | string, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));

/** "12 min", "5 h", "7 days" (F9 0): never seconds. */
export function spanWords(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return plural(Math.round(hours / 24), 'day');
}

const spokenSpan = (ms: number) =>
  spanWords(ms)
    .replace(' min', ' minutes')
    .replace(' h', ' hours')
    .replace(/^1 (minute|hour)s$/, '1 $1');

/** U22: "Active now", "Today", "Yesterday", "3 days ago", "Nov 2", "Nov 2, 2025", "Never". */
export function lastSeenWords(
  lastSeen: Date | null,
  now: Date,
  timeZone: string,
): { words: string; activeNow: boolean } {
  if (!lastSeen) return { words: 'Never', activeNow: false };
  if (now.getTime() - lastSeen.getTime() <= 5 * 60_000)
    return { words: 'Active now', activeNow: true };
  const today = dayKey(now, timeZone);
  const seen = dayKey(lastSeen, timeZone);
  const days = Math.round((Date.parse(today) - Date.parse(seen)) / 86_400_000);
  if (days <= 0) return { words: 'Today', activeNow: false };
  if (days === 1) return { words: 'Yesterday', activeNow: false };
  if (days < 7) return { words: `${days} days ago`, activeNow: false };
  const sameYear = today.slice(0, 4) === seen.slice(0, 4);
  return {
    words: parts(lastSeen, timeZone, {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }),
    activeNow: false,
  };
}

// ------------------------------------------------------------------ roles, statuses, flags (A86.3)

export const ROLE_WORDS: Record<RoleKind, string> = {
  customer: 'Customer',
  applicant: 'Applicant',
  'partner-approved': 'Partner · Approved',
  'partner-suspended': 'Partner · Suspended',
  kitchen: 'Kitchen',
  support: 'Support',
  'content-editor': 'Content editor',
  admin: 'Admin',
};

export const ROLE_NAME: Record<Role, string> = {
  customer: 'Customer',
  partner: 'Partner',
  kitchen: 'Kitchen',
  support: 'Support',
  content_editor: 'Content editor',
  admin: 'Admin',
};

/** "Morgan Diaz (Support)"; the platform reads "Foodz (automatic)". */
export function staffWords(name: string | null, role: string | null): string {
  if (!name || role === 'system') return 'Foodz (automatic)';
  return `${name} (${isRole(role) ? ROLE_NAME[role] : 'Staff'})`;
}

export function statusWords(
  kind: StatusKind,
  facts: { endsAt: Date | null; orderNumber: string | null },
  now: Date,
  timeZone: string,
): { words: string; spoken: string } {
  switch (kind) {
    case 'active':
      return { words: 'Active', spoken: 'Active' };
    case 'unconfirmed':
      return { words: 'Email not confirmed', spoken: 'Email not confirmed' };
    case 'pending': {
      const words = facts.orderNumber
        ? `Ban starts after order ${facts.orderNumber}`
        : 'Ban starts after a delivery';
      return { words, spoken: words };
    }
    default: {
      if (!facts.endsAt) return { words: 'Banned', spoken: 'Banned' };
      const left = facts.endsAt.getTime() - now.getTime();
      if (left <= 24 * 3_600_000) {
        return {
          words: `Banned · ends in ${spanWords(left)}`,
          spoken: `Banned, ends in ${spokenSpan(left)}`,
        };
      }
      return {
        words: `Banned until ${parts(facts.endsAt, timeZone, { month: 'short', day: 'numeric' })}`,
        spoken: `Banned until ${parts(facts.endsAt, timeZone, { month: 'long', day: 'numeric' })}`,
      };
    }
  }
}

export const FLAG_WORDS: Record<UserFlag, string> = {
  'frequent-requests': 'Frequent requests',
  'upheld-reports': '3 upheld reports in 30 days',
  'plate-used': 'Plate also used',
  'id-used': 'ID also used',
  'shared-phone': 'Same phone as a banned account',
  'shared-card': 'Card also used by a banned account',
  'no-two-factor': 'No two-factor',
};

/** Design 2.8: a flag as a sentence; a banned staff account stays unnamed for SUPPORT (lead). */
export function flagSentence(
  kind: 'shared-phone' | 'shared-card',
  other: { name: string | null; bannedAt: Date | null; hiddenStaff: boolean },
  timeZone: string,
): string {
  const lead =
    kind === 'shared-phone'
      ? 'Same phone as a banned account'
      : 'Card also used by a banned account';
  const tail = kind === 'shared-card' ? " Only the card's fingerprint is compared." : '';
  if (other.hiddenStaff || !other.name) return `${lead}: a banned staff account.${tail}`;
  const when = other.bannedAt
    ? ` · banned ${parts(other.bannedAt, timeZone, { month: 'short', day: 'numeric' })}`
    : '';
  return `${lead}: ${other.name}${when}.${tail}`;
}

// ------------------------------------------------------------------ effects (A89, design 2.4)

export interface EffectFacts {
  kind: BanEffectKind;
  state: EffectState;
  detail: Record<string, unknown>;
  /** Live facts the line reads at display time: order number, refund state, courier names. */
  live: {
    orderNumber?: string;
    refundCents?: number | null;
    refunded?: boolean;
    refundFailed?: { caseId: string; caseNumber: number } | null;
    courierFirst?: string | null;
    nextCourierFirst?: string | null;
    personFirst?: string;
    caseNumbers?: number[];
  };
  masked: boolean;
}

/** One line of "What the ban did", or null for effects that aren't shown. */
export function effectWords(
  facts: EffectFacts,
): { state: 'pending' | 'done' | 'failed'; words: string } | null {
  const { kind, detail, live } = facts;
  const state = facts.state === 'skipped' ? 'done' : facts.state;
  const number = facts.masked ? '' : live.orderNumber ? ` ${live.orderNumber}` : '';
  const count = typeof detail.count === 'number' ? detail.count : 0;
  switch (kind) {
    case 'sessions':
      return state === 'pending'
        ? { state, words: `Signing out of ${plural(count, 'device')}…` }
        : {
            state,
            words:
              count === 0 ? 'Not signed in anywhere' : `Signed out of ${plural(count, 'device')}`,
          };
    case 'courier-offline':
      return state === 'pending'
        ? { state, words: `Taking ${live.personFirst ?? 'the courier'} offline…` }
        : { state, words: 'Taken offline' };
    case 'offer-withdrawn': {
      if (state === 'pending') return null;
      const next = live.nextCourierFirst
        ? ` · offered to ${live.nextCourierFirst}`
        : ' · finding a courier';
      return {
        state: 'done',
        words: `Offer for order${number} withdrawn${facts.masked ? '' : next}`,
      };
    }
    case 'delivery-released':
      return state === 'pending'
        ? null
        : { state: 'done', words: `Order${number} back to dispatch` };
    case 'carried-now':
      return {
        state: 'done',
        words: facts.masked
          ? 'Courier signed out · finish the order from its page'
          : `${live.personFirst ?? 'The courier'} signed out · finish order${number} from its page`,
      };
    case 'order-cancel': {
      if (state === 'pending') return { state, words: `Cancelling order${number}…` };
      if (live.refundFailed && !facts.masked) {
        return {
          state: 'failed',
          words: `Refund for order${number} failed. It's in the support queue.`,
        };
      }
      if (state === 'failed')
        return { state, words: `Order${number} couldn't be cancelled. Finish it from its page.` };
      const cents =
        typeof live.refundCents === 'number' && live.refundCents > 0 ? live.refundCents : null;
      if (facts.masked)
        return { state, words: cents ? 'Order cancelled · refund sent' : 'Order cancelled' };
      if (!cents) return { state, words: `Order${number} cancelled` };
      return {
        state,
        words: `Order${number} cancelled · ${formatPrice(cents)} ${live.refunded ? 'refunded' : 'refund sent to Stripe'}`,
      };
    }
    case 'order-bring-back': {
      if (state === 'pending') return { state, words: `Cancelling order${number}…` };
      if (state === 'failed')
        return { state, words: `Order${number} couldn't be cancelled. Finish it from its page.` };
      if (facts.masked || !live.courierFirst)
        return { state, words: `Order${number} cancelled · the food comes back` };
      return {
        state,
        words: `Order${number} cancelled · ${live.courierFirst} is bringing the food back`,
      };
    }
    case 'order-unpaid':
      return state === 'pending'
        ? { state, words: `Cancelling order${number}…` }
        : { state, words: `Order${number} cancelled · payment stopped` };
    case 'order-finish':
      return { state: 'done', words: `Order${number} is finishing · staff confirm the hand-over` };
    case 'cases-released': {
      const numbers = live.caseNumbers ?? [];
      if (numbers.length === 0) return null;
      return {
        state: 'done',
        words:
          numbers.length === 1
            ? `Case ${numbers[0]} back to unassigned`
            : `Cases ${numbers.join(', ')} back to unassigned`,
      };
    }
    case 'ratings': {
      if (state === 'pending') return { state, words: 'Setting aside ratings…' };
      const n = typeof detail.count === 'number' ? detail.count : 0;
      return n === 0 ? null : { state, words: `${plural(n, 'rating')} set aside` };
    }
    case 'email':
      if (state === 'pending') return { state, words: 'Sending the email…' };
      if (state === 'failed')
        return { state, words: `The email to ${live.personFirst ?? 'them'} bounced.` };
      return { state, words: 'Email sent' };
    default:
      return null;
  }
}

// ------------------------------------------------------------------ history (A87.6, design 2.9)

export interface HistoryFacts {
  kind: HistoryKind;
  actorName: string | null;
  actorRole: string | null;
  at: Date;
  data: Record<string, unknown>;
  oldEndsAt: Date | null;
  newEndsAt: Date | null;
  oldText: string | null;
  newText: string | null;
  note: string | null;
  firstName: string;
  orderNumber?: string | null;
  attempts?: { count: number; lastAt: Date };
  masked: boolean;
}

const HIDDEN = 'Hidden for demo staff';

export function historySentence(
  facts: HistoryFacts,
  timeZone: string,
): { sentence: string; details: string[] } {
  const by = facts.masked ? 'Foodz staff' : staffWords(facts.actorName, facts.actorRole);
  const ends = (at: Date | null) => (at ? dateTimeWords(at, timeZone).words : 'no end date');
  const reasonLine = (text: string | null) =>
    facts.masked
      ? HIDDEN
      : text
        ? `Reason ${facts.firstName} sees: ${text}`
        : `No reason given. ${facts.firstName} sees only the dates.`;
  const details: string[] = [];
  switch (facts.kind) {
    case 'banned':
    case 'ban-pending': {
      details.push(reasonLine(facts.newText));
      if (facts.note) details.push(facts.masked ? HIDDEN : `Note for staff: ${facts.note}`);
      details.push(
        facts.newEndsAt ? `Until ${dateTimeWords(facts.newEndsAt, timeZone).words}` : 'No end date',
      );
      if (typeof facts.data.caseNumber === 'number')
        details.push(`From case ${facts.data.caseNumber}`);
      const sentence =
        facts.kind === 'banned'
          ? `Banned by ${by}`
          : `Ban set to start after order ${facts.orderNumber ?? ''} by ${by}`.replace(
              'order  by',
              'a delivery by',
            );
      return { sentence, details };
    }
    case 'ban-started': {
      const how = facts.data.how;
      const number = facts.orderNumber ?? '';
      const sentence =
        how === 'delivered'
          ? `Ban started when order ${number} was delivered`
          : how === 'cancelled'
            ? `Ban started when order ${number} was cancelled`
            : 'Ban started after 90 minutes';
      return { sentence, details };
    }
    case 'ban-undone': {
      const minutes = typeof facts.data.minutes === 'number' ? facts.data.minutes : null;
      const later =
        minutes === null
          ? ''
          : minutes < 1
            ? ' less than a minute later'
            : ` ${plural(minutes, 'minute')} later`;
      const before = facts.data.wasActive === false ? ' before it started' : later;
      return { sentence: `Undone by ${by}${before}`, details };
    }
    case 'ban-lifted':
      if (facts.note) details.push(facts.masked ? HIDDEN : `Why: ${facts.note}`);
      return { sentence: `Lifted by ${by}`, details };
    case 'ban-expired':
      return { sentence: `Ended on its own at ${clockWords(facts.at, timeZone)}`, details };
    case 'ban-cancelled':
      return { sentence: `Cancelled before it started by ${by}`, details: ['Nothing was sent.'] };
    case 'ban-ends-changed':
      if (facts.note) details.push(facts.masked ? HIDDEN : `Why: ${facts.note}`);
      return {
        sentence: `End date changed from ${ends(facts.oldEndsAt)} to ${ends(facts.newEndsAt)} by ${by}`,
        details,
      };
    case 'ban-reason-changed':
      if (facts.masked) details.push(HIDDEN);
      else {
        details.push(
          `Was: ${facts.oldText ?? 'no reason'}`,
          `Now: ${facts.newText ?? 'no reason'}`,
        );
        if (facts.note) details.push(`Why: ${facts.note}`);
      }
      return { sentence: `Reason changed by ${by}`, details };
    case 'role-changed': {
      const from = isRole(facts.data.from) ? ROLE_NAME[facts.data.from] : 'another role';
      const to = isRole(facts.data.to) ? ROLE_NAME[facts.data.to] : 'another role';
      return { sentence: `Role changed from ${from} to ${to} by ${by}`, details };
    }
    case 'signed-out-everywhere':
      return { sentence: `Signed out of all devices by ${by}`, details };
    default: {
      const a = facts.attempts;
      if (!a) return { sentence: 'Sign-in attempts while banned', details };
      return {
        sentence: `${plural(a.count, 'sign-in attempt')} while banned · last at ${clockWords(a.lastAt, timeZone)}`,
        details,
      };
    }
  }
}

// ------------------------------------------------------------------ races (A99.4)

export interface RaceEvent {
  kind: string;
  actorName: string | null;
  actorRole: string | null;
  actorKind: string;
  at: string;
  data: Record<string, unknown>;
}

/** "Morgan Diaz banned Mila a moment ago." from the newest history entry. */
export function raceWords(
  event: RaceEvent | null,
  firstName: string,
  timeZone: string,
  orderNumber?: string | null,
): string {
  if (!event) return `${firstName}'s account changed a moment ago. Check it again.`;
  const who = event.actorName ?? 'Foodz';
  switch (event.kind) {
    case 'banned':
    case 'ban-pending':
      return `${who} banned ${firstName} a moment ago.`;
    case 'ban-lifted':
      return `${who} lifted ${firstName}'s ban a moment ago.`;
    case 'ban-undone':
      return `${who} undid ${firstName}'s ban a moment ago.`;
    case 'ban-expired':
      return `${firstName}'s ban ended on its own at ${clockWords(utcInstant(event.at), timeZone)}.`;
    case 'ban-started':
      return event.data.how === 'cap'
        ? `${firstName}'s ban started a moment ago.`
        : `${firstName}'s ban started when order ${orderNumber ?? ''} was ${event.data.how === 'cancelled' ? 'cancelled' : 'delivered'}.`.replace(
            'order  was',
            'the order was',
          );
    case 'ban-cancelled':
      return `${who} cancelled ${firstName}'s ban a moment ago.`;
    case 'ban-ends-changed':
    case 'ban-reason-changed':
      return `${who} changed ${firstName}'s ban a moment ago.`;
    case 'role-changed':
      return `${who} changed ${firstName}'s role a moment ago.`;
    case 'signed-out-everywhere':
      return `${who} signed ${firstName} out everywhere a moment ago.`;
    default:
      return `${firstName}'s account changed a moment ago. Check it again.`;
  }
}

// ------------------------------------------------------------------ notices (design 3)

export const NOTICES = {
  banned: (name: string) => `${name} is banned.`,
  pending: (name: string, number: string) => `${name}'s ban starts after order ${number}.`,
  undone: (name: string) => `${name}'s ban is undone.`,
  cancelled: (name: string, first: string) =>
    `${name}'s ban is cancelled. Nothing was sent to ${first}.`,
  lifted: (name: string, first: string, emailed: boolean) =>
    `${name}'s ban is lifted.${emailed ? ` We've emailed ${first}.` : ''}`,
  ends: (name: string, first: string, ends: string | null, emailed: boolean) =>
    `${name}'s ban now ${ends ? `ends ${ends}` : 'has no end date'}.${emailed ? ` We've emailed ${first}.` : ''}`,
  reason: (name: string, first: string, emailed: boolean) =>
    `${name}'s ban reason is changed.${emailed ? ` We've emailed ${first}.` : ''}`,
  signedOut: (name: string, first: string, emailed: boolean) =>
    `${name} is signed out on every device.${emailed ? ` We've emailed ${first}.` : ''}`,
  role: (name: string, first: string, role: string, emailed: boolean) =>
    `${name}'s role is now ${role}.${emailed ? ` We've emailed ${first}.` : ''}`,
} as const;

/** "Something changed: Mila placed order 1076 a moment ago." (A88.2) */
export function previewChangeWords(
  change:
    | { kind: 'new-order' | 'picked-up' | 'order-ended'; number: string }
    | { kind: 'banned' | 'other' },
  firstName: string,
  courierFirst: string | null,
): string {
  switch (change.kind) {
    case 'new-order':
      return `Something changed: ${firstName} placed order ${change.number} a moment ago.`;
    case 'picked-up':
      return `Something changed: ${courierFirst ?? 'The courier'} picked up order ${change.number} a moment ago.`;
    case 'order-ended':
      return `Something changed: order ${change.number} isn't open any more.`;
    case 'banned':
      return `Something changed: ${firstName} was banned a moment ago.`;
    default:
      return 'Something changed a moment ago. Check what will happen again.';
  }
}

// ------------------------------------------------------------------ emails (design 8, X7.3)

/** What a ban did to one order, as the person reads it (no courier, no reason). */
export type BanOrderLine =
  | { number: string; outcome: 'refunded'; refundCents: number; cardLabel: string }
  | { number: string; outcome: 'not-charged' | 'finishing' };

interface MailBase {
  timeZone: string;
  phoneDisplay: string;
}

export type AccountEmailFacts = MailBase &
  (
    | {
        kind: 'banned';
        since: Date;
        until: Date | null;
        reason: string | null;
        courier: { holdingCents: number; balanceCents: number } | null;
        creditCents: number;
        orders: BanOrderLine[];
      }
    | {
        kind: 'active-again' | 'undone';
        courier: boolean;
        /** F6 suspended his partner account as well: the ban's end doesn't let him deliver. */
        partnerSuspended?: boolean;
      }
    | { kind: 'changed'; until: Date | null; reason: string | null; reasonChanged: boolean }
    | {
        kind:
          | 'signed-out-everywhere'
          | 'staff-access-granted'
          | 'staff-access-removed'
          | 'staff-role-changed';
      }
  );

export interface AccountEmailWords {
  subject: string;
  paragraphs: string[];
  /** A button to a page of the site, or none. */
  action: { label: string; path: string } | null;
}

const SUSPENDED = 'Your Foodz account is suspended';
const DONT_COME_BACK =
  "Some things don't come back: you'll need to sign in again on each device, and your cart is empty. Orders we cancelled stay cancelled, and their refunds stand.";

function orderLine(line: BanOrderLine): string {
  switch (line.outcome) {
    case 'refunded':
      return `We cancelled order ${line.number} and refunded ${formatPrice(line.refundCents)} to ${line.cardLabel}. It can take 5 to 10 business days to reach your account.`;
    case 'not-charged':
      return `We cancelled order ${line.number}. You haven't been charged.`;
    default:
      return `Order ${line.number} is on its way and will be delivered as usual.`;
  }
}

/** Every email about the account, as words; the sender adds the layout and the plain-text twin. */
export function accountEmail(facts: AccountEmailFacts): AccountEmailWords {
  const contact = `If you think this is a mistake, reply to this email or call ${facts.phoneDisplay}.`;
  switch (facts.kind) {
    case 'banned': {
      const paragraphs = [
        `Since ${dateTimeWords(facts.since, facts.timeZone).words}.`,
        facts.until
          ? `Until ${dateTimeWords(facts.until, facts.timeZone).words}.`
          : "There's no end date.",
      ];
      if (facts.reason) paragraphs.push(`Reason: ${facts.reason}`);
      if (facts.courier)
        paragraphs.push('This stops deliveries and ordering food with this account.');
      paragraphs.push(...facts.orders.map(orderLine));
      if (facts.creditCents > 0) {
        paragraphs.push(
          `Your ${formatPrice(facts.creditCents)} store credit stays on your account, but you can't use it while your account is suspended.`,
        );
      }
      if (facts.courier && facts.courier.holdingCents > 0) {
        paragraphs.push(
          `You hold ${formatPrice(facts.courier.holdingCents)} in cash for Foodz. Please hand it in at the counter.`,
        );
      } else if (facts.courier && facts.courier.balanceCents > 0) {
        paragraphs.push(
          `Foodz owes you ${formatPrice(facts.courier.balanceCents)}. We'll pay it as usual.`,
        );
      }
      paragraphs.push(contact);
      return { subject: SUSPENDED, paragraphs, action: null };
    }
    case 'active-again':
      return {
        subject: 'Your Foodz account is active again',
        paragraphs: [
          !facts.courier
            ? 'Sign in to order.'
            : facts.partnerSuspended
              ? "Sign in to order. Your partner account is still suspended, so you can't deliver yet."
              : 'You can deliver again once you go online.',
          DONT_COME_BACK,
        ],
        action: { label: 'Sign in', path: '/sign-in' },
      };
    case 'undone':
      return {
        subject: 'Sorry, your Foodz account is active again',
        paragraphs: [
          "Sorry, your Foodz account was suspended by mistake. It's active again.",
          DONT_COME_BACK,
        ],
        action: { label: 'Sign in', path: '/sign-in' },
      };
    case 'changed': {
      const paragraphs = [
        facts.until
          ? `Your Foodz account suspension now ends on ${dateTimeWords(facts.until, facts.timeZone).words}.`
          : 'Your Foodz account suspension now has no end date.',
      ];
      if (facts.reasonChanged && facts.reason) paragraphs.push(`Reason: ${facts.reason}`);
      return { subject: 'Your Foodz account suspension has changed', paragraphs, action: null };
    }
    case 'signed-out-everywhere':
      return {
        subject: "You've been signed out of Foodz",
        paragraphs: [
          "Foodz support signed you out on all your devices. If you didn't ask for this, reset your password.",
        ],
        action: { label: 'Reset your password', path: '/forgot-password' },
      };
    case 'staff-access-granted':
      return {
        subject: 'Your Foodz account now has staff access',
        paragraphs: ['Sign in again. Staff tools ask you to set up two-factor sign-in first.'],
        action: { label: 'Sign in', path: '/sign-in' },
      };
    case 'staff-access-removed':
      return {
        subject: 'Your Foodz account no longer has staff access',
        paragraphs: ['Sign in again to use Foodz as a customer.'],
        action: { label: 'Sign in', path: '/sign-in' },
      };
    default:
      // Staff to staff (Q12, design 8): no role names, no admin's name.
      return {
        subject: 'Your Foodz staff role has changed',
        paragraphs: [
          'Your staff role on Foodz has changed, so you were signed out on every device.',
          'Sign in again to use your staff tools. Your two-factor sign-in stays as it is.',
        ],
        action: { label: 'Sign in', path: '/sign-in' },
      };
  }
}

// ------------------------------------------------------------------ the ban screen (S1.2)

/** The screen's lines from `app_ban_screen`'s answer, whose times are zone-less UTC (S2). */
export function banScreenOf(
  ban: { since: string; until: string | null; reason: string | null; role: string },
  timeZone: string,
): BanScreen {
  const sinceAt = utcInstant(ban.since);
  const untilAt = ban.until ? utcInstant(ban.until) : null;
  const since = dateTimeWords(sinceAt, timeZone);
  const until = untilAt
    ? dateTimeWords(untilAt, timeZone)
    : { words: 'No end date', spoken: 'No end date' };
  return {
    kind: banScreenKind(isRole(ban.role) ? ban.role : 'customer'),
    since: sinceAt.toISOString(),
    until: untilAt ? untilAt.toISOString() : null,
    reason: ban.reason,
    sinceWords: since.words,
    sinceSpoken: since.spoken,
    untilWords: until.words,
    untilSpoken: until.spoken,
  };
}
