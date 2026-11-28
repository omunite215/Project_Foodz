import { createHash } from 'node:crypto';
import { parsePhone } from '@/lib/phone';
import type { Role } from '@/server/auth/roles';
import { isDeployedProduction } from '@/server/deployment';
import {
  BAN_EFFECT_KINDS,
  type BanDuration,
  type RoleChoice,
  type RoleKind,
  type StatusKind,
} from './schema';

type Env = Record<string, string | undefined>;

/*
 * Pure rules for F11: who may do what to whom (the access table, deny by default), end instants
 * in store time, statuses, the search, the preview's fingerprint and the plan of a ban's effects.
 */

// ------------------------------------------------------------------ timings (Y8.1)

export interface UsersTimings {
  undoMinutes: number;
  pendingCapMinutes: number;
  minLeadMinutes: number;
  sweepSeconds: number;
}

export const USERS_DEFAULTS: UsersTimings = {
  undoMinutes: 10,
  pendingCapMinutes: 90,
  minLeadMinutes: 60,
  sweepSeconds: 300,
};

const KNOBS: Record<keyof UsersTimings, string> = {
  undoMinutes: 'BAN_UNDO_MINUTES',
  pendingCapMinutes: 'BAN_PENDING_CAP_MINUTES',
  minLeadMinutes: 'BAN_MIN_LEAD_MINUTES',
  sweepSeconds: 'BAN_EXPIRY_SWEEP_SECONDS',
};
const isOn = (value: string | undefined) => value === '1' || value === 'true';

/**
 * The story's values, or shorter ones under F7's test-only flag (`FOODZ_TEST_TIMING=1`), never on
 * a production deployment. The database keeps the story's values as the outer fence.
 */
export function usersTimings(env: Env = process.env): UsersTimings {
  const timings = { ...USERS_DEFAULTS };
  if (!isOn(env.FOODZ_TEST_TIMING) || isDeployedProduction(env)) return timings;
  for (const key of [
    'undoMinutes',
    'pendingCapMinutes',
    'minLeadMinutes',
    'sweepSeconds',
  ] as const) {
    const raw = env[KNOBS[key]];
    if (raw === undefined || raw === '') continue;
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0 && value <= USERS_DEFAULTS[key]) timings[key] = value;
  }
  return timings;
}

// ------------------------------------------------------------------ who may (A94, K6)

export type UsersAction =
  | 'read'
  | 'ban'
  | 'undo'
  | 'cancel-pending'
  | 'lift'
  | 'change'
  | 'sign-out'
  | 'change-role';

export interface Viewer {
  userId: string;
  role: Role;
  isDemo: boolean;
  twoFactor: boolean;
}

export interface TargetFacts {
  id: string;
  role: Role;
  firstName: string;
  isDemo: boolean;
  deleted: boolean;
  /** An active admin (A94.3) and how many other active admins there are. */
  activeAdmin: boolean;
  otherActiveAdmins: number;
  ban: { id: string; state: 'PENDING' | 'ACTIVE'; bannedBy: string | null; createdAt: Date } | null;
  hasPartnerRow: boolean;
  orderInProgress: string | null;
  carrying: string | null;
}

export type RefusalCode =
  | 'FORBIDDEN'
  | 'TWO_FACTOR_REQUIRED'
  | 'DEMO_READ_ONLY'
  | 'NOT_FOUND'
  | 'CANNOT_BAN_SELF'
  | 'STAFF_NEEDS_ADMIN'
  | 'DEMO_ACCOUNT'
  | 'ALREADY_BANNED'
  | 'NOT_BANNED'
  | 'LAST_ADMIN'
  | 'LIFT_NEEDS_ADMIN'
  | 'UNDO_WINDOW_OVER'
  | 'COURIER_BUSY'
  | 'ROLE_CHANGE_REFUSED';

export type RefusalWhy = 'self' | 'banned' | 'partner' | 'order-in-progress';

export type Decision =
  | { ok: true }
  | { ok: false; code: RefusalCode; words: string; why?: RefusalWhy };

export const isStaffRole = (role: Role) => role !== 'customer' && role !== 'partner';

export const REFUSAL_WORDS = {
  self: "You can't ban your own account.",
  selfRole: "You can't change your own role.",
  selfSignOut: 'Use Sign out of all other devices in your account settings.',
  staffNeedsAdmin: 'Only an admin can ban a staff account.',
  lastAdmin: 'Foodz needs at least one admin who can sign in. Make someone else an admin first.',
  demoAccount: "Demo accounts can't be banned or changed. They reset every night.",
  demoReadOnly: 'Read-only in the demo',
  liftNeedsAdmin: 'Only an admin can lift a ban.',
  cancelNotYours: 'Only the person who set this ban, or an admin, can cancel it.',
  liftBanFirst: 'Lift the ban first.',
  partnerRole: "Partners can't have a staff role. Staff need a separate account.",
  notFound: 'That account could not be found.',
} as const;

const no = (code: RefusalCode, words: string, why?: RefusalWhy): Decision => ({
  ok: false,
  code,
  words,
  ...(why && { why }),
});

/**
 * One row of the access table for one action (contract §16), deny by default. The service calls
 * it before the transaction and to draw each row's and page's actions; the database repeats it.
 */
export function authorize(
  viewer: Viewer,
  target: TargetFacts,
  action: UsersAction,
  now: Date,
  timings: UsersTimings = USERS_DEFAULTS,
): Decision {
  const staffViewer = viewer.role === 'support' || viewer.role === 'admin';
  if (!staffViewer)
    return no('FORBIDDEN', "You don't have access to users. Ask an admin if you need it.");
  if (!viewer.isDemo && !viewer.twoFactor)
    return no('TWO_FACTOR_REQUIRED', 'Set up two-factor sign-in to use staff tools.');
  if (target.deleted) return no('NOT_FOUND', REFUSAL_WORDS.notFound);
  const staffTarget = isStaffRole(target.role);
  if (viewer.role === 'support' && staffTarget && target.id !== viewer.userId) {
    return action === 'ban'
      ? no('STAFF_NEEDS_ADMIN', REFUSAL_WORDS.staffNeedsAdmin)
      : no('NOT_FOUND', REFUSAL_WORDS.notFound);
  }
  if (action === 'read') return { ok: true };
  if (viewer.isDemo) return no('DEMO_READ_ONLY', REFUSAL_WORDS.demoReadOnly);
  if (target.id === viewer.userId) {
    if (action === 'change-role') return no('ROLE_CHANGE_REFUSED', REFUSAL_WORDS.selfRole, 'self');
    if (action === 'sign-out') return no('FORBIDDEN', REFUSAL_WORDS.selfSignOut);
    return no('CANNOT_BAN_SELF', REFUSAL_WORDS.self);
  }
  if (target.isDemo) return no('DEMO_ACCOUNT', REFUSAL_WORDS.demoAccount);
  const name = target.firstName;
  const lastAdmin = target.activeAdmin && target.otherActiveAdmins === 0;

  switch (action) {
    case 'ban':
      if (target.ban) {
        return no(
          'ALREADY_BANNED',
          viewer.role === 'admin'
            ? `${name} is already banned. Change the end date instead.`
            : `${name} is already banned.`,
        );
      }
      if (lastAdmin) return no('LAST_ADMIN', REFUSAL_WORDS.lastAdmin);
      return { ok: true };
    case 'undo': {
      if (!target.ban) return no('NOT_BANNED', `${name}'s ban has already ended.`);
      if (target.ban.bannedBy !== viewer.userId) {
        return no('FORBIDDEN', 'Only the person who set this ban can undo it.');
      }
      const until = target.ban.createdAt.getTime() + timings.undoMinutes * 60_000;
      if (now.getTime() >= until) {
        return no(
          'UNDO_WINDOW_OVER',
          viewer.role === 'admin'
            ? 'The 10 minutes to undo are over. Use Lift ban instead.'
            : 'The 10 minutes to undo are over. Only an admin can lift the ban now.',
        );
      }
      return { ok: true };
    }
    case 'cancel-pending':
      if (target.ban?.state !== 'PENDING')
        return no('NOT_BANNED', `${name}'s ban isn't waiting any more.`);
      if (target.ban.bannedBy !== viewer.userId && viewer.role !== 'admin') {
        return no('FORBIDDEN', REFUSAL_WORDS.cancelNotYours);
      }
      return { ok: true };
    case 'lift':
    case 'change':
      if (viewer.role !== 'admin') return no('LIFT_NEEDS_ADMIN', REFUSAL_WORDS.liftNeedsAdmin);
      if (!target.ban) return no('NOT_BANNED', `${name}'s ban has already ended.`);
      if (target.ban.state === 'PENDING') {
        return no('NOT_BANNED', `${name}'s ban hasn't started yet. Cancel it instead.`);
      }
      return { ok: true };
    case 'sign-out':
      if (target.carrying) {
        return no(
          'COURIER_BUSY',
          `${name} is carrying order ${target.carrying}. Try again after it's delivered.`,
        );
      }
      return { ok: true };
    case 'change-role':
      if (viewer.role !== 'admin') return no('FORBIDDEN', 'Only an admin can change a role.');
      if (target.ban) return no('ROLE_CHANGE_REFUSED', REFUSAL_WORDS.liftBanFirst, 'banned');
      if (target.role === 'partner' || target.hasPartnerRow) {
        return no('ROLE_CHANGE_REFUSED', REFUSAL_WORDS.partnerRole, 'partner');
      }
      if (target.orderInProgress) {
        return no(
          'ROLE_CHANGE_REFUSED',
          `${name} has order ${target.orderInProgress} in progress. Change the role after it's delivered.`,
          'order-in-progress',
        );
      }
      return { ok: true };
    default:
      return no('FORBIDDEN', 'You do not have access to this.');
  }
}

/** A97.2: a role change that would leave no active admin. */
export const leavesNoAdmin = (target: TargetFacts, to: RoleChoice) =>
  target.activeAdmin && to !== 'admin' && target.otherActiveAdmins === 0;

// ------------------------------------------------------------------ end instants (A88.1, B9)

/** The UTC offset of a time zone at an instant, in minutes (New York: -300 or -240). */
function offsetMinutes(atMs: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(atMs))
      .map((part) => [part.type, part.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((asUtc - Math.floor(atMs / 1000) * 1000) / 60_000);
}

/**
 * The instant a store wall-clock time names ("2026-11-27", "20:45" in New York). A time skipped
 * by the spring change moves an hour on; a repeated autumn hour takes its first occurrence.
 */
export function storeTimeToUtc(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0);
  const HALF_DAY = 12 * 3_600_000;
  // The offsets in force half a day before and after: one of them names this wall time, or both
  // do (the repeated hour), or neither (the skipped hour).
  const before = wall - offsetMinutes(wall - HALF_DAY, timeZone) * 60_000;
  const after = wall - offsetMinutes(wall + HALF_DAY, timeZone) * 60_000;
  const shows = (at: number) => at + offsetMinutes(at, timeZone) * 60_000 === wall;
  const matching = [before, after].filter(shows);
  if (matching.length > 0) return new Date(Math.min(...matching));
  return new Date(before);
}

export function endsAtFor(duration: BanDuration, now: Date, timeZone: string): Date | null {
  if (duration.kind === 'none') return null;
  if (duration.kind === 'for') return new Date(now.getTime() + duration.hours * 3_600_000);
  return storeTimeToUtc(duration.date, duration.time, timeZone);
}

export type EndProblem = 'past' | 'soon' | 'far';

/** A88.4, A93.4: at least an hour (the knob) from now, at most 2 years. */
export function endProblem(
  endsAt: Date | null,
  now: Date,
  minLeadMinutes = USERS_DEFAULTS.minLeadMinutes,
): EndProblem | null {
  if (!endsAt) return null;
  const gap = endsAt.getTime() - now.getTime();
  if (gap <= 0) return 'past';
  if (gap < minLeadMinutes * 60_000) return 'soon';
  const far = new Date(now);
  far.setUTCFullYear(far.getUTCFullYear() + 2);
  if (endsAt.getTime() > far.getTime()) return 'far';
  return null;
}

// ------------------------------------------------------------------ roles and statuses (A86.3)

export function roleKindOf(role: Role, partnerStatus: string | null): RoleKind {
  switch (role) {
    case 'partner':
      return partnerStatus === 'SUSPENDED' ? 'partner-suspended' : 'partner-approved';
    case 'customer':
      return partnerStatus === 'APPLIED' ? 'applicant' : 'customer';
    case 'content_editor':
      return 'content-editor';
    default:
      return role;
  }
}

export function statusKindOf(row: { banState: string | null; emailVerified: boolean }): StatusKind {
  if (row.banState === 'ACTIVE') return 'banned';
  if (row.banState === 'PENDING') return 'pending';
  return row.emailVerified ? 'active' : 'unconfirmed';
}

export const roleChoiceOf = (role: Role): RoleChoice | null => (role === 'partner' ? null : role);

// ------------------------------------------------------------------ search (A86.4)

export interface SearchKinds {
  nameLike: string | null;
  emailLike: string | null;
  phone: string | null;
  orderNumber: string | null;
  id: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const likeEscape = (value: string) => value.replaceAll(/[\\%_]/g, (c) => `\\${c}`);

/**
 * What a typed term may match: an account id, an order number, a phone in any format, or part of
 * a name (accents and case ignored) or email. LIKE patterns are escaped; never a user's regex.
 */
export function classifySearch(raw: string): SearchKinds | null {
  const term = raw.trim();
  if (term.length < 2) return null;
  if (UUID.test(term)) {
    return {
      nameLike: null,
      emailLike: null,
      phone: null,
      orderNumber: null,
      id: term.toLowerCase(),
    };
  }
  const digits = term.replaceAll(/\D/g, '');
  const looksLikePhone = /^[\d\s()+.-]+$/.test(term) && digits.length >= 10;
  const phone = looksLikePhone ? (parsePhone(term, 'US')?.e164 ?? null) : null;
  const orderNumber = /^S?\d{3,9}$/i.test(term) ? term.toUpperCase() : null;
  const lower = term.toLowerCase();
  const textual = !phone && !/^\d+$/.test(term);
  return {
    nameLike: textual ? `%${likeEscape(stripAccents(lower))}%` : null,
    emailLike: textual ? `%${likeEscape(lower)}%` : null,
    phone,
    orderNumber,
    id: null,
  };
}

export const stripAccents = (value: string) => value.normalize('NFD').replaceAll(/\p{M}/gu, '');

// ------------------------------------------------------------------ the preview (A88.2)

export interface PreviewFacts {
  role: Role;
  banId: string | null;
  orders: {
    orderId: string;
    number: string;
    status: string;
    paymentStatus: string;
    deliveryState: string | null;
  }[];
  offers: string[];
  beforePickup: string[];
  carrying: string | null;
}

/** A fingerprint of what the ban will act on; any change between opening and submitting shows. */
export function previewToken(facts: PreviewFacts): string {
  const canonical = JSON.stringify({
    role: facts.role,
    banId: facts.banId,
    orders: facts.orders
      .map((o) => `${o.orderId}:${o.status}:${o.paymentStatus}:${o.deliveryState ?? ''}`)
      .toSorted(),
    offers: facts.offers.toSorted(),
    beforePickup: facts.beforePickup.toSorted(),
    carrying: facts.carrying,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export type PreviewChange =
  | { kind: 'new-order'; number: string }
  | { kind: 'picked-up'; number: string }
  | { kind: 'order-ended'; number: string }
  | { kind: 'banned' }
  | { kind: 'other' };

/** What changed between two sets of facts, for "Something changed: …" (A88.2). */
export function previewChange(before: PreviewFacts, after: PreviewFacts): PreviewChange {
  if (!before.banId && after.banId) return { kind: 'banned' };
  const old = new Map(before.orders.map((o) => [o.orderId, o]));
  for (const order of after.orders) {
    const was = old.get(order.orderId);
    if (!was) return { kind: 'new-order', number: order.number };
    if (was.status !== 'PICKED_UP' && order.status === 'PICKED_UP')
      return { kind: 'picked-up', number: order.number };
  }
  const now = new Set(after.orders.map((o) => o.orderId));
  for (const order of before.orders)
    if (!now.has(order.orderId)) return { kind: 'order-ended', number: order.number };
  return { kind: 'other' };
}

// ------------------------------------------------------------------ the plan (§2.5)

export interface PlanFacts {
  partnerId: string | null;
  online: boolean;
  offers: string[];
  beforePickup: string[];
  carriedDeliveryId: string | null;
  orders: { orderId: string; status: string }[];
  staff: boolean;
  receivesEmail: boolean;
}

export interface PlannedEffect {
  kind: string;
  targetKey?: string;
  detail?: Record<string, unknown>;
}

export type OrderChoiceKind = 'cancel' | 'finish' | 'unpaid';

/** The order effect for a choice: unpaid orders always stop, picked-up food comes back. */
export function orderEffectKind(status: string, choice: OrderChoiceKind) {
  if (status === 'PENDING_PAYMENT') return 'order-unpaid';
  if (choice === 'finish') return 'order-finish';
  return status === 'PICKED_UP' ? 'order-bring-back' : 'order-cancel';
}

/** Every effect a ban will run, so "What the ban did" is complete from the first paint (D8). */
export function planEffects(
  facts: PlanFacts,
  choices: ReadonlyMap<string, OrderChoiceKind>,
  carriedNow: boolean,
): PlannedEffect[] {
  const plan: PlannedEffect[] = [{ kind: 'sessions' }, { kind: 'realtime' }];
  if (
    facts.partnerId &&
    (facts.online || facts.offers.length > 0 || facts.beforePickup.length > 0)
  ) {
    plan.push({ kind: 'courier-offline', detail: { partnerId: facts.partnerId } });
  }
  for (const offer of facts.offers) plan.push({ kind: 'offer-withdrawn', targetKey: offer });
  for (const delivery of facts.beforePickup)
    plan.push({ kind: 'delivery-released', targetKey: delivery });
  if (carriedNow && facts.carriedDeliveryId)
    plan.push({ kind: 'carried-now', targetKey: facts.carriedDeliveryId });
  for (const order of facts.orders) {
    const choice =
      order.status === 'PENDING_PAYMENT' ? 'unpaid' : (choices.get(order.orderId) ?? 'cancel');
    plan.push({ kind: orderEffectKind(order.status, choice), targetKey: order.orderId });
  }
  if (facts.staff) plan.push({ kind: 'cases-released' });
  plan.push({ kind: 'ratings' }, { kind: 'flags' }, { kind: 'late-orders' });
  if (facts.receivesEmail) plan.push({ kind: 'email' });
  return plan;
}

const effectRank = (kind: string) => BAN_EFFECT_KINDS.findIndex((known) => known === kind);

/**
 * The order the job runs effects in: the table's (§2.5), whatever order they were planned in, so
 * late order effects still come before the email. Unknown kinds are dropped.
 */
export function sortEffects<T extends { kind: string; targetKey: string }>(
  rows: readonly T[],
): T[] {
  return rows
    .filter((row) => effectRank(row.kind) >= 0)
    .toSorted(
      (a, b) => effectRank(a.kind) - effectRank(b.kind) || a.targetKey.localeCompare(b.targetKey),
    );
}

// ------------------------------------------------------------------ a courier whose ban waits (K3.1)

/** The partner routes a courier keeps while his ban waits for his delivery to end. */
export const PENDING_BAN_ROUTES: ReadonlySet<string> = new Set([
  'partner.me',
  'partner.deliveries.current',
  'partner.deliveries.picked-up',
  'partner.deliveries.hand-over',
  'partner.deliveries.no-answer-report',
  'partner.deliveries.problem',
  'partner.reports-send',
  'partner.locations',
  'partner.offers.current',
  'partner.notices',
]);

// ------------------------------------------------------------------ last seen (U22)

export type LastSeen = 'now' | 'today' | 'yesterday' | 'days' | 'date' | 'never';
