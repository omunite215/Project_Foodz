import 'server-only';
import { v7 as uuidv7 } from 'uuid';
import { formatPrice, plural } from '@/lib/format';
import { isRole, type Role } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs, runAsSystem } from '@/server/db/context';
import { AppError, type AppErrorCode, notFound, rateLimited } from '@/server/errors';
import { inngest } from '@/server/jobs/client';
import {
  userBanned,
  userBanPending,
  userBanScheduled,
  userEmailRequested,
  userSessionsEnded,
  userUnbanned,
  type UserEmailKind,
} from '@/server/jobs/user-events';
import { logger } from '@/server/logger';
import { firstNameOf } from '@/server/modules/account/schema';
import { audit } from '@/server/modules/audit/service';
import { getStoreStatus } from '@/server/modules/menu/service';
import { cardLabel } from '@/server/modules/orders/text';
import { passStepUp, stepUpFreshUntilFor } from '@/server/modules/staff/service';
import { announceCourierSignedOut } from '@/server/modules/tracking/service';
import { warningProblem } from '@/server/modules/support/rules';
import { announceReleasedCases, announceSessionEnded, announceUserChanged } from './live';
import * as repo from './repo';
import {
  authorize,
  type Decision,
  endProblem,
  endsAtFor,
  isStaffRole,
  leavesNoAdmin,
  type OrderChoiceKind,
  planEffects,
  previewChange,
  type PreviewFacts,
  previewToken,
  REFUSAL_WORDS,
  type TargetFacts,
  type UsersAction,
  usersTimings,
  type Viewer,
} from './rules';
import {
  BAN_PRESET_KEYS,
  BAN_PRESETS,
  type BanPreview,
  type BanResult,
  banUserInput,
  cancelPendingBanInput,
  changeBanInput,
  changeRoleInput,
  type EndResult,
  liftBanInput,
  previewBanInput,
  signOutEverywhereInput,
  undoBanInput,
  USERS_FIELD_ERRORS,
} from './schema';
import {
  clockWords,
  dateTimeWords,
  NOTICES,
  previewChangeWords,
  raceWords,
  type RaceEvent,
  ROLE_NAME,
  utcInstant,
} from './text';

/*
 * Staff writes on accounts (contract §2, §3, §10, §11): the access table first, the code step
 * before any lock, then one transaction through the definer functions, then the realtime notice
 * and the events whose jobs run the effects. Reads live in directory.ts.
 */

/** What a refusal tells the client besides its words (`AppError.details`). */
export interface UsersRefusalDetails {
  words?: string;
  closeOnly?: boolean;
  version?: number;
  why?: string;
  orderNumber?: string;
}

const STATUS: Record<Exclude<Decision, { ok: true }>['code'], number> = {
  FORBIDDEN: 403,
  TWO_FACTOR_REQUIRED: 403,
  DEMO_READ_ONLY: 403,
  NOT_FOUND: 404,
  CANNOT_BAN_SELF: 403,
  STAFF_NEEDS_ADMIN: 403,
  LIFT_NEEDS_ADMIN: 403,
  DEMO_ACCOUNT: 409,
  ALREADY_BANNED: 409,
  NOT_BANNED: 409,
  LAST_ADMIN: 409,
  UNDO_WINDOW_OVER: 409,
  COURIER_BUSY: 409,
  ROLE_CHANGE_REFUSED: 409,
};

function refuse(decision: Decision): void {
  if (decision.ok) return;
  throw new AppError(decision.code, decision.words, STATUS[decision.code], {
    details: { words: decision.words, closeOnly: true, ...(decision.why && { why: decision.why }) },
  });
}

const viewerOf = (actor: UserActor): Viewer => ({
  userId: actor.userId,
  role: actor.role,
  isDemo: actor.isDemo,
  // requirePermission has already refused staff without two-factor.
  twoFactor: !actor.isDemo,
});

const zoneAt = async (now: Date) => (await getStoreStatus(now)).timeZone;

export interface LoadedTarget {
  row: repo.AccountRow;
  extras: repo.TargetExtras;
  facts: TargetFacts;
  firstName: string;
  role: Role;
}

/** The account as the caller may see it, with what the access table needs. 404 otherwise. */
export async function loadTarget(actor: UserActor, userId: string): Promise<LoadedTarget> {
  const loaded = await runAs(actor, async (ctx) => {
    const row = await repo.findAccount(ctx, userId);
    if (!row) return null;
    return { row, extras: await repo.findTargetExtras(ctx, userId) };
  });
  if (!loaded) throw notFound('That account');
  const { row, extras } = loaded;
  const role: Role = isRole(row.role) ? row.role : 'customer';
  const firstName = firstNameOf(row.name) || row.name;
  return {
    row,
    extras,
    role,
    firstName,
    facts: {
      id: row.id,
      role,
      firstName,
      isDemo: row.isDemo,
      // The directory leaves deleted accounts out, so a row found is never deleted.
      deleted: false,
      activeAdmin: extras.activeAdmin,
      otherActiveAdmins: extras.otherActiveAdmins,
      ban:
        row.banId && row.banState && row.banCreatedAt
          ? {
              id: row.banId,
              state: row.banState,
              bannedBy: row.banBannedBy,
              createdAt: row.banCreatedAt,
            }
          : null,
      hasPartnerRow: row.partnerId !== null,
      orderInProgress: extras.orderInProgress,
      carrying: extras.carrying,
    },
  };
}

export function check(
  actor: UserActor,
  target: LoadedTarget,
  action: UsersAction,
  now = new Date(),
) {
  refuse(authorize(viewerOf(actor), target.facts, action, now, usersTimings()));
}

/** The code step (A99.1): at most every 10 minutes for bans, lifts, changes and role changes. */
async function stepUp(actor: UserActor, code: unknown, now: Date) {
  if (await stepUpFreshUntilFor(actor, now)) return;
  await passStepUp(actor, code, now, 'users');
}

const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function raceEventOf(value: unknown): RaceEvent | null {
  if (!isRecord(value) || typeof value.kind !== 'string') return null;
  return {
    kind: value.kind,
    actorName: typeof value.actorName === 'string' ? value.actorName : null,
    actorRole: typeof value.actorRole === 'string' ? value.actorRole : null,
    actorKind: text(value.actorKind),
    at: text(value.at),
    data: isRecord(value.data) ? value.data : {},
  };
}

const refusal = (
  code: AppErrorCode,
  words: string,
  status = 409,
  extra: UsersRefusalDetails = {},
) => new AppError(code, words, status, { details: { words, closeOnly: true, ...extra } });

function raceError(
  outcome: repo.Outcome,
  firstName: string,
  timeZone: string,
  code: 'STALE_VERSION' | 'NOT_BANNED' = 'STALE_VERSION',
) {
  const words = raceWords(raceEventOf(outcome.event), firstName, timeZone);
  return new AppError(code, words, 409, {
    details: {
      words,
      closeOnly: true,
      ...(typeof outcome.version === 'number' && { version: outcome.version }),
    } satisfies UsersRefusalDetails,
  });
}

/** The definer functions' refusals, in the access table's words. */
function outcomeError(
  outcome: repo.Outcome,
  target: { firstName: string },
  timeZone: string,
): AppError {
  const name = target.firstName;
  const words = refusal;
  switch (outcome.outcome) {
    case 'not-found':
      return notFound('That account');
    case 'not-allowed':
    case 'not-yours':
      return words('FORBIDDEN', 'You do not have access to this.', 403);
    case 'self':
      return words('CANNOT_BAN_SELF', REFUSAL_WORDS.self, 403);
    case 'demo':
      return words('DEMO_ACCOUNT', REFUSAL_WORDS.demoAccount);
    case 'staff-needs-admin':
      return words('STAFF_NEEDS_ADMIN', REFUSAL_WORDS.staffNeedsAdmin, 403);
    case 'already-banned':
      return words('ALREADY_BANNED', `${name} is already banned.`);
    case 'last-admin':
      return words('LAST_ADMIN', REFUSAL_WORDS.lastAdmin);
    case 'lift-needs-admin':
      return words('LIFT_NEEDS_ADMIN', REFUSAL_WORDS.liftNeedsAdmin, 403);
    case 'changed':
      return raceError(outcome, name, timeZone);
    case 'not-banned':
      return raceError(outcome, name, timeZone, 'NOT_BANNED');
    case 'not-started':
    case 'not-pending':
      return words('NOT_BANNED', `${name}'s ban isn't in a state for this any more.`);
    case 'window-over':
      return words(
        'UNDO_WINDOW_OVER',
        'The 10 minutes to undo are over. Only an admin can lift the ban now.',
      );
    case 'rate-limited': {
      const retryAt =
        typeof outcome.retryAt === 'string'
          ? utcInstant(outcome.retryAt).getTime()
          : Date.now() + 3_600_000;
      return rateLimited(
        "You've banned 20 accounts this hour. Ask an admin to take over.",
        Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)),
      );
    }
    case 'courier-busy':
      return words(
        'COURIER_BUSY',
        `${name} is carrying order ${text(outcome.orderNumber)}. Try again after it's delivered.`,
      );
    case 'role-refused':
      return words(
        'ROLE_CHANGE_REFUSED',
        roleRefusalWords(text(outcome.why), name, text(outcome.orderNumber)),
        409,
        { why: text(outcome.why) },
      );
    case 'changed-facts':
      return words('BAN_PREVIEW_CHANGED', previewChangeWords({ kind: 'other' }, name, null));
    case 'bad-end':
      return new AppError('INVALID_INPUT', USERS_FIELD_ERRORS.endSoon, 422, {
        fieldErrors: { duration: [USERS_FIELD_ERRORS.endSoon] },
      });
    case 'bad-source':
      return new AppError('INVALID_INPUT', "That case isn't about this account.", 422);
    case 'nothing-changed':
      return new AppError('INVALID_INPUT', USERS_FIELD_ERRORS.nothingChanged, 422, {
        fieldErrors: { reason: [USERS_FIELD_ERRORS.nothingChanged] },
      });
    default:
      logger.error({ outcome: outcome.outcome }, 'unexpected users outcome');
      return new AppError('CONFLICT', 'Something changed. Check the account again.', 409);
  }
}

function roleRefusalWords(why: string, name: string, orderNumber: string) {
  switch (why) {
    case 'banned':
      return REFUSAL_WORDS.liftBanFirst;
    case 'partner':
      return REFUSAL_WORDS.partnerRole;
    case 'order-in-progress':
      return `${name} has order ${orderNumber} in progress. Change the role after it's delivered.`;
    case 'same-role':
      return 'Choose a different role.';
    default:
      return REFUSAL_WORDS.selfRole;
  }
}

function endFieldError(problem: 'past' | 'soon' | 'far', changing: boolean) {
  const message =
    problem === 'far'
      ? USERS_FIELD_ERRORS.endFar
      : problem === 'past' && changing
        ? USERS_FIELD_ERRORS.endPast
        : USERS_FIELD_ERRORS.endSoon;
  return new AppError('INVALID_INPUT', message, 422, { fieldErrors: { duration: [message] } });
}

async function send(events: Parameters<typeof inngest.send>[0][]) {
  if (events.length === 0) return;
  try {
    await inngest.send(events.flat());
  } catch (error) {
    // The change stands; the sweep re-sends what is still pending.
    logger.error({ err: error, alert: 'users-event' }, 'could not queue a users event');
  }
}

export const emailEvent = (
  userId: string,
  banId: string | null,
  kind: UserEmailKind,
  eventId: string,
) =>
  userEmailRequested.create(
    { userId, banId, kind, eventId },
    { id: `user-email-${eventId}-${kind}` },
  );

// ------------------------------------------------------------------ facts shared by the preview and the ban

interface BanFacts {
  orders: repo.OpenOrderRow[];
  courier: repo.CourierFacts | null;
  counts: repo.AccountCounts;
}

async function banFacts(ctx: DbContext, userId: string): Promise<BanFacts> {
  const orders = await repo.openOrders(ctx, userId);
  const courier = await repo.courierFacts(ctx, userId);
  const counts = await repo.accountCounts(ctx, userId);
  return { orders, courier, counts };
}

function previewFactsOf(target: LoadedTarget, facts: BanFacts): PreviewFacts {
  return {
    role: target.role,
    banId: target.row.banId,
    orders: facts.orders.map((o) => ({
      orderId: o.orderId,
      number: o.number,
      status: o.status,
      paymentStatus: o.paymentStatus,
      deliveryState: o.deliveryStatus,
    })),
    offers: facts.courier?.offers.map((o) => o.offerId) ?? [],
    beforePickup: facts.courier?.beforePickup.map((d) => d.deliveryId) ?? [],
    carrying: facts.courier?.carrying?.deliveryId ?? null,
  };
}

const STATUS_WORDS: Record<string, string> = {
  PLACED: 'New',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  READY: 'Ready',
};

/** "card $53.97", "cash $53.97", and a seeded card order "card $56.12 (sample)" (review P3). */
const paidWords = (o: repo.OpenOrderRow) =>
  `${o.paymentMethod === 'CARD' ? 'card' : 'cash'} ${formatPrice(o.totalCents)}${o.isSample ? ' (sample)' : ''}`;

const refundableCents = (o: repo.OpenOrderRow) =>
  o.paymentMethod === 'CARD' && ['PAID', 'PARTIALLY_REFUNDED'].includes(o.paymentStatus)
    ? Math.max(0, o.totalCents - o.refundedCents)
    : 0;

const receivesEmail = (row: repo.AccountRow) => !row.isDemo;

// ------------------------------------------------------------------ the preview (A88.2)

export async function previewBan(
  actor: UserActor,
  input: unknown,
  now = new Date(),
  options: { caseId?: string } = {},
): Promise<BanPreview> {
  const parsed = previewBanInput.parse(input);
  const target = await loadTarget(actor, parsed.userId);
  check(actor, target, 'ban', now);
  const timeZone = await zoneAt(now);
  const timings = usersTimings();
  const facts = await runAs(actor, (ctx) => banFacts(ctx, parsed.userId));
  const name = target.row.name;
  const first = target.firstName;
  const lines: BanPreview['lines'] = [];
  const staff = isStaffRole(target.role);
  const carrying = facts.courier?.carrying ?? null;

  if (staff && facts.counts.staffSignedIn) {
    lines.push({
      kind: 'staff-signed-in',
      icon: 'MonitorSmartphone',
      words: `${first} is signed in to staff tools now and will be signed out at once.`,
    });
  } else {
    lines.push({
      kind: 'sessions',
      icon: 'LogOut',
      words: carrying
        ? `${first} stays signed in for order ${carrying.number} only.`
        : facts.counts.devicesToday > 0
          ? `${first} will be signed out on every device at once (${plural(facts.counts.devicesToday, 'device')} active today).`
          : `${first} isn't signed in anywhere right now.`,
    });
  }

  const orders: BanPreview['orders'] = [];
  const unpaid: BanPreview['unpaid'] = [];
  for (const order of facts.orders) {
    if (order.status === 'PENDING_PAYMENT') {
      unpaid.push({
        orderId: order.orderId,
        number: order.number,
        status: order.status,
        words: `Order ${order.number} · Waiting for payment · ${order.paymentMethod === 'CARD' ? 'card' : 'cash'}. It will be cancelled. A payment that still comes through is refunded automatically.`,
      });
      continue;
    }
    const courier = order.courierName ? firstNameOf(order.courierName) : null;
    const pickedUp = order.status === 'PICKED_UP';
    const statusText = pickedUp
      ? `On its way with ${courier ?? 'the courier'}`
      : (STATUS_WORDS[order.status] ?? 'Open');
    const refund = refundableCents(order);
    const label =
      order.cardBrand && order.cardLast4 ? cardLabel(order.cardBrand, order.cardLast4) : 'the card';
    orders.push({
      orderId: order.orderId,
      number: order.number,
      status: order.status,
      headWords: `Order ${order.number} · ${statusText} · ${paidWords(order)}`,
      choices: ['cancel', 'finish'],
      cancelWords: pickedUp
        ? `${courier ?? 'The courier'} will be asked to bring the food back to Foodz Kitchen. ${courier ?? 'The courier'} is paid as for any delivery cancelled after pickup.`
        : order.isSample && order.paymentMethod === 'CARD'
          ? // F5's line: a seeded card order has no card payment behind it.
            "We'll cancel it. Sample order: there's no card payment to refund."
          : refund > 0
            ? `We'll cancel it and refund ${formatPrice(refund)} to ${label} in full.`
            : "We'll cancel it. Nothing was charged.",
      finishWords: courier
        ? `The kitchen and ${courier} carry on. ${first} can't see the delivery code, so ${courier} will call Foodz Kitchen at the door and staff confirm the hand-over.`
        : `The kitchen carries on. ${first} can't see the delivery code, so the courier will call Foodz Kitchen at the door and staff confirm the hand-over.`,
      isNew: false,
    });
  }

  const courier = facts.courier;
  let carryingBlock: BanPreview['carrying'] = null;
  if (courier) {
    if (courier.offers.length > 0) {
      lines.push({
        kind: 'courier-offer',
        icon: 'PowerOff',
        words: `${first} is online with an offer for order ${courier.offers[0]?.number ?? ''}. ${first} will be taken offline, and the offer goes to the next courier.`,
      });
    } else if (courier.online && !carrying && courier.beforePickup.length === 0) {
      lines.push({
        kind: 'courier-online',
        icon: 'PowerOff',
        words: `${first} is online. ${first} will be taken offline at once.`,
      });
    }
    for (const held of courier.beforePickup) {
      lines.push({
        kind: 'courier-before-pickup',
        icon: 'Undo2',
        words: `${first} has order ${held.number} (not picked up). Banning ${first} gives it back to dispatch.`,
      });
    }
    if (carrying) {
      const capAt = new Date(now.getTime() + timings.pendingCapMinutes * 60_000);
      const cap = clockWords(capAt, timeZone);
      carryingBlock = {
        deliveryId: carrying.deliveryId,
        orderId: carrying.orderId,
        number: carrying.number,
        pickedUpWords: `${first} is carrying order ${carrying.number}${carrying.pickedUpAt ? ` (picked up ${clockWords(carrying.pickedUpAt, timeZone)})` : ''}.`,
        capAt: capAt.toISOString(),
        capAtWords: cap,
        afterWords: `${first} finishes order ${carrying.number} first. ${first} gets no new offers and can't go online again. The ban starts the moment the order is delivered or cancelled, or at ${cap} at the latest.`,
        nowWords: `${first} is signed out at once and can't enter the customer's code. You'll need to call ${first} and finish order ${carrying.number} from its page.`,
        sessionWordsAfter: `${first} stays signed in for order ${carrying.number} only.`,
        sessionWordsNow: `${first} will be signed out on every device at once.`,
        footerAfter: `The ban starts when order ${carrying.number} ends, at ${cap} at the latest.`,
      };
    }
    if (courier.holdingCents > 0) {
      lines.push({
        kind: 'courier-money',
        icon: 'Banknote',
        words: `${first} holds ${formatPrice(courier.holdingCents)} in cash for Foodz. It still needs handing in, and payouts can still be recorded.`,
      });
    } else if (courier.balanceCents > 0) {
      lines.push({
        kind: 'courier-money',
        icon: 'Wallet',
        words: `Foodz owes ${first} ${formatPrice(courier.balanceCents)} and still pays it.`,
      });
    }
    if (target.role === 'partner') {
      lines.push({
        kind: 'partner-status',
        icon: 'Bike',
        words: `${first}'s partner status stays ${courier.status === 'SUSPENDED' ? 'Suspended' : 'Approved'}.`,
      });
    }
  }
  if (facts.counts.creditCents > 0) {
    lines.push({
      kind: 'credit',
      icon: 'Ticket',
      words: `${first}'s ${formatPrice(facts.counts.creditCents)} store credit stays on the account but can't be used during the ban.`,
    });
  }
  if (facts.counts.ratings > 0) {
    lines.push({
      kind: 'ratings',
      icon: 'Star',
      words:
        `${first}'s ${plural(facts.counts.ratings, 'rating')} stop counting during the ban.`.replace(
          'rating stop',
          'rating stops',
        ),
    });
  }
  if (facts.counts.casesFiled.length > 0) {
    const numbers = facts.counts.casesFiled.map((c) => c.number);
    lines.push({
      kind: 'cases-filed',
      icon: 'LifeBuoy',
      words:
        numbers.length === 1
          ? `${first}'s open request (case ${numbers[0]}) stays in the queue, tagged Account banned.`
          : `${first}'s ${numbers.length} open requests (cases ${numbers.join(', ')}) stay in the queue, tagged Account banned.`,
    });
  }
  if (staff) {
    const held = facts.counts.casesHeld;
    if (held.length > 0) {
      lines.push({
        kind: 'staff-cases',
        icon: 'ClipboardList',
        words: `${first} has ${plural(held.length, 'case')} (${held.map((c) => c.number).join(', ')}). ${held.length === 1 ? 'It goes' : 'They go'} back to unassigned.`,
      });
    }
    lines.push({
      kind: 'staff-role',
      icon: 'UserCog',
      words: `${first} keeps the ${ROLE_NAME[target.role]} role, so lifting the ban gives it back.`,
    });
  }
  if (receivesEmail(target.row))
    lines.push({ kind: 'email', icon: 'Mail', words: `We'll email ${first}.` });

  let defaults: BanPreview['defaults'] = { reason: null, note: null };
  if (options.caseId) {
    const c = await runAs(actor, (ctx) => repo.findCaseForBan(ctx, options.caseId ?? ''));
    if (c) defaults = { reason: casePrefill(c), note: `Case ${c.number}` };
  }
  const minEndsAt = new Date(now.getTime() + timings.minLeadMinutes * 60_000);
  const maxEndsAt = new Date(now);
  maxEndsAt.setUTCFullYear(maxEndsAt.getUTCFullYear() + 2);
  return {
    userId: target.row.id,
    name,
    firstName: first,
    idempotencyKey: uuidv7(),
    version: target.row.version,
    previewToken: previewToken(previewFactsOf(target, facts)),
    stepUpRequired: !(await stepUpFreshUntilFor(actor, now)),
    lines,
    orders,
    unpaid,
    carrying: carryingBlock,
    partnerHint: target.role === 'partner' && courier?.status === 'APPROVED',
    presets: BAN_PRESET_KEYS.map((key) => ({
      key,
      words: BAN_PRESETS[key],
    })),
    defaults,
    limits: { minEndsAt: minEndsAt.toISOString(), maxEndsAt: maxEndsAt.toISOString() },
  };
}

/** A92.1: the reason prefilled from the report's category (design 3.3). */
function casePrefill(c: repo.CaseForBan): string | null {
  if (c.kind === 'FROM_COURIER') return BAN_PRESETS.abusive;
  switch (c.category) {
    case 'LATE':
      return 'Repeated very late deliveries';
    case 'RUDE':
      return BAN_PRESETS.abusive;
    case 'UNSAFE_DRIVING':
      return 'Unsafe driving';
    case 'FOOD_TAMPERED':
      return "Tampering with customers' food";
    case 'EXTRA_MONEY':
      return 'Asked customers for extra money';
    default:
      return null;
  }
}

// ------------------------------------------------------------------ the ban (K2)

export interface BanOptions {
  now?: Date;
  /** F10's report decision, written in the ban's own transaction (A92.1). */
  within?: (ctx: DbContext, banId: string) => Promise<void>;
  /** The upheld report the ban records (A92.5). */
  reportCaseId?: string;
}

export async function banUser(
  actor: UserActor,
  input: unknown,
  options: BanOptions = {},
): Promise<BanResult> {
  const now = options.now ?? new Date();
  const parsed = banUserInput.parse(input);
  const target = await loadTarget(actor, parsed.userId).catch(async (error: unknown) => {
    // A94.2: SUPPORT can't see staff, but a direct ban of one is refused in words.
    if (error instanceof AppError && error.code === 'NOT_FOUND' && actor.role === 'support') {
      const role = await runAsSystem('ban target role', (ctx) => repo.findRole(ctx, parsed.userId));
      if (role && isRole(role) && isStaffRole(role)) {
        throw refusal('STAFF_NEEDS_ADMIN', REFUSAL_WORDS.staffNeedsAdmin, 403);
      }
    }
    throw error;
  });
  check(actor, target, 'ban', now);
  const timeZone = await zoneAt(now);
  const timings = usersTimings();

  const endsAt = endsAtFor(parsed.duration, now, timeZone);
  const problem = endProblem(endsAt, now, timings.minLeadMinutes);
  if (problem) throw endFieldError(problem, false);

  const caseId = parsed.source?.caseId ?? options.reportCaseId;
  if (caseId) {
    const c = await runAs(actor, (ctx) => repo.findCaseForBan(ctx, caseId));
    const about =
      c &&
      ((c.kind === 'ABOUT_COURIER' && c.partnerUserId === target.row.id) ||
        (c.kind === 'FROM_COURIER' && c.orderUserId === target.row.id));
    if (!about) throw new AppError('INVALID_INPUT', "That case isn't about this account.", 422);
    const reporter = c.kind === 'ABOUT_COURIER' ? c.customerName : c.partnerName;
    if (
      parsed.reason &&
      warningProblem(parsed.reason, { orderNumber: c.orderNumber, customerName: reporter })
    ) {
      throw new AppError('INVALID_INPUT', USERS_FIELD_ERRORS.reportDetails, 422, {
        fieldErrors: { reason: [USERS_FIELD_ERRORS.reportDetails] },
      });
    }
  }

  await stepUp(actor, parsed.stepUp, now);

  const box: { outcome: repo.Outcome | null; partnerId: string | null; pending: boolean } = {
    outcome: null,
    partnerId: null,
    pending: false,
  };
  await runAs(actor, async (ctx) => {
    const lock = await repo.lockAccount(ctx, parsed.userId, parsed.expectedVersion);
    if (lock.outcome !== 'ok') throw outcomeError(lock, target, timeZone);
    const facts = await banFacts(ctx, parsed.userId);
    const current = previewFactsOf(target, facts);
    if (previewToken(current) !== parsed.previewToken) {
      // The caller re-reads the preview; the words say what changed since it was opened.
      const seen: PreviewFacts = {
        ...current,
        banId: target.row.banId,
        orders: parsed.seen.map((o) => {
          const latest = facts.orders.find((x) => x.orderId === o.orderId);
          return {
            orderId: o.orderId,
            number: latest?.number ?? '',
            status: o.status,
            paymentStatus: '',
            deliveryState: null,
          };
        }),
      };
      const change = previewChange(seen, current);
      const picked =
        change.kind === 'picked-up'
          ? facts.orders.find((o) => o.number === change.number)
          : undefined;
      const words = previewChangeWords(
        change,
        target.firstName,
        picked?.courierName ? firstNameOf(picked.courierName) : null,
      );
      throw new AppError('BAN_PREVIEW_CHANGED', words, 409, {
        details: { words } satisfies UsersRefusalDetails,
      });
    }
    const choices = new Map<string, OrderChoiceKind>();
    for (const order of facts.orders) {
      if (order.status === 'PENDING_PAYMENT') {
        choices.set(order.orderId, 'unpaid');
        continue;
      }
      const chosen = parsed.orderChoices.find((c) => c.orderId === order.orderId);
      if (!chosen) {
        throw new AppError(
          'BAN_PREVIEW_CHANGED',
          previewChangeWords({ kind: 'other' }, target.firstName, null),
          409,
        );
      }
      if (chosen.choice === 'finish' && !chosen.note) {
        const message = USERS_FIELD_ERRORS.finishNote(order.number);
        throw new AppError('INVALID_INPUT', message, 422, {
          fieldErrors: { [`orderChoices.${order.orderId}`]: [message] },
        });
      }
      choices.set(order.orderId, chosen.choice);
    }
    const carrying = facts.courier?.carrying ?? null;
    const waitForDelivery = Boolean(carrying) && parsed.startAfterDelivery !== false;
    const carriedNow = Boolean(carrying) && !waitForDelivery;
    const plan = waitForDelivery
      ? []
      : planEffects(
          {
            partnerId: facts.courier?.partnerId ?? null,
            online: facts.courier?.online ?? false,
            offers: facts.courier?.offers.map((o) => o.offerId) ?? [],
            beforePickup: facts.courier?.beforePickup.map((d) => d.deliveryId) ?? [],
            carriedDeliveryId: carrying?.deliveryId ?? null,
            orders: facts.orders.map((o) => ({ orderId: o.orderId, status: o.status })),
            staff: isStaffRole(target.role),
            receivesEmail: receivesEmail(target.row),
          },
          choices,
          carriedNow,
        );
    const emailEffect = plan.find((e) => e.kind === 'email');
    if (emailEffect && facts.courier) {
      // P76.2: the courier's balance at the moment of the ban.
      emailEffect.detail = {
        holdingCents: facts.courier.holdingCents,
        balanceCents: facts.courier.balanceCents,
      };
    }
    const outcome = await repo.banUser(ctx, {
      userId: parsed.userId,
      key: parsed.idempotencyKey,
      expectedVersion: parsed.expectedVersion,
      reason: parsed.reason ?? null,
      staffNote: parsed.staffNote ?? null,
      endsAt: endsAt?.toISOString() ?? null,
      source: parsed.from,
      sourceCaseId: caseId ?? null,
      pending:
        waitForDelivery && carrying
          ? { deliveryId: carrying.deliveryId, capMinutes: timings.pendingCapMinutes }
          : null,
      carriedNowDeliveryId: carriedNow ? (carrying?.deliveryId ?? null) : null,
      orders: facts.orders.map((o) => ({
        orderId: o.orderId,
        choice: choices.get(o.orderId) ?? 'cancel',
        note: parsed.orderChoices.find((c) => c.orderId === o.orderId)?.note ?? null,
        status: o.status,
        paidWith: o.isSample ? 'sample' : o.paymentMethod === 'CARD' ? 'card' : 'cash',
      })),
      effects: plan,
    });
    box.outcome = outcome;
    box.partnerId = facts.courier?.partnerId ?? null;
    box.pending = waitForDelivery;
    if (outcome.outcome === 'replayed') return;
    if (outcome.outcome !== 'banned') throw outcomeError(outcome, target, timeZone);
    const banId = String(outcome.banId);
    if (options.within) await options.within(ctx, banId);
    if (options.reportCaseId) await repo.markReportBanned(ctx, options.reportCaseId, banId);
    await audit(ctx, {
      action: waitForDelivery ? 'user.ban-pending' : 'user.banned',
      targetType: 'user',
      targetId: parsed.userId,
      data: {
        banId,
        targetRole: target.role,
        source: caseId ? 'case' : parsed.from,
        caseId: caseId ?? null,
        endsAt: endsAt?.toISOString() ?? null,
        preset: presetOf(parsed.reason),
        reasonGiven: Boolean(parsed.reason),
        noteGiven: Boolean(parsed.staffNote),
        orders: facts.orders.length,
        effects: plan.map((e) => e.kind),
      },
    });
  });

  const outcome: repo.Outcome = box.outcome ?? { outcome: 'not-found' };
  const banId = String(outcome.banId);
  const version = typeof outcome.version === 'number' ? outcome.version : 0;
  const undoUntil = new Date(now.getTime() + timings.undoMinutes * 60_000).toISOString();
  const name = target.row.name;
  if (outcome.outcome === 'replayed') {
    return {
      banId,
      state: outcome.state === 'PENDING' ? 'PENDING' : 'ACTIVE',
      version,
      undoUntil,
      noticeWords: NOTICES.banned(name),
      replayed: true,
    };
  }
  const staff = isStaffRole(target.role);
  if (box.pending) {
    const carrying = target.extras.carrying ?? '';
    await announceUserChanged(parsed.userId, staff, now);
    await send([
      userBanPending.create(
        {
          banId,
          userId: parsed.userId,
          deliveryId: target.extras.carryingDeliveryId ?? '',
          capAt:
            // Zone-less UTC from the database; `new Date` would read it in the server's zone.
            typeof outcome.capAt === 'string' ? utcInstant(outcome.capAt).toISOString() : undoUntil,
        },
        { id: `user-ban-pending-${banId}` },
      ),
    ]);
    if (outcome.alert === true)
      logger.warn({ alert: 'user-ban-burst', actorId: actor.userId }, 'many bans this hour');
    return {
      banId,
      state: 'PENDING',
      version,
      undoUntil,
      noticeWords: NOTICES.pending(name, carrying),
      replayed: false,
    };
  }
  await announceSessionEnded(parsed.userId, box.partnerId, now);
  // S6.2 within 5 s: the customer's page and the boards hear of a courier signed out with food
  // in the bag at once, not when the job gets to it (it repeats this).
  const carriedNow = parsed.startAfterDelivery === false ? target.extras.carryingDeliveryId : null;
  if (carriedNow) await announceCourierSignedOut(carriedNow).catch(() => 'none');
  await announceUserChanged(parsed.userId, staff, now);
  await announceReleasedCases(Array.isArray(outcome.caseIds) ? outcome.caseIds.map(String) : []);
  const events: Parameters<typeof inngest.send>[0][] = [
    userBanned.create(
      { banId, userId: parsed.userId, at: now.toISOString() },
      { id: `user-banned-${banId}` },
    ),
  ];
  if (endsAt) {
    events.push(
      userBanScheduled.create(
        { banId, version: 0, endsAt: endsAt.toISOString() },
        { id: `user-ban-scheduled-${banId}-0` },
      ),
    );
  }
  await send(events);
  if (outcome.alert === true)
    logger.warn({ alert: 'user-ban-burst', actorId: actor.userId }, 'many bans this hour');
  return {
    banId,
    state: 'ACTIVE',
    version,
    undoUntil,
    noticeWords: NOTICES.banned(name),
    replayed: false,
  };
}

const presetOf = (reason: string | undefined) =>
  BAN_PRESET_KEYS.find((key) => BAN_PRESETS[key] === reason) ?? null;

// ------------------------------------------------------------------ ending and changing (K4, K5)

async function targetOfBan(actor: UserActor, banId: string) {
  const ban = await runAs(actor, (ctx) => repo.findBan(ctx, banId));
  if (!ban) throw notFound('That ban');
  const target = await loadTarget(actor, ban.userId);
  return { ban, target };
}

function endedEvent(outcome: repo.Outcome, how: 'lifted' | 'undone' | 'cancelled', now: Date) {
  return userUnbanned.create(
    {
      banId: String(outcome.banId),
      userId: String(outcome.userId),
      how,
      wasActive: outcome.wasActive === true,
      at: now.toISOString(),
    },
    { id: `user-unbanned-${String(outcome.banId)}` },
  );
}

export async function undoBan(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<EndResult> {
  const parsed = undoBanInput.parse(input);
  const { target } = await targetOfBan(actor, parsed.banId);
  check(actor, target, 'undo', now);
  const timeZone = await zoneAt(now);
  const outcome = await runAs(actor, async (ctx) => {
    const r = await repo.undoBan(
      ctx,
      parsed.banId,
      parsed.expectedVersion,
      usersTimings().undoMinutes,
    );
    if (r.outcome !== 'ended') throw outcomeError(r, target, timeZone);
    await audit(ctx, {
      action: 'user.ban-undone',
      targetType: 'user',
      targetId: target.row.id,
      data: { banId: parsed.banId, targetRole: target.role, wasActive: r.wasActive === true },
    });
    return r;
  });
  await announceUserChanged(target.row.id, isStaffRole(target.role), now);
  await send([endedEvent(outcome, 'undone', now)]);
  return {
    banId: parsed.banId,
    version: Number(outcome.version ?? 0),
    noticeWords: NOTICES.undone(target.row.name),
  };
}

export async function cancelPendingBan(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<EndResult> {
  const parsed = cancelPendingBanInput.parse(input);
  const { target } = await targetOfBan(actor, parsed.banId);
  check(actor, target, 'cancel-pending', now);
  const timeZone = await zoneAt(now);
  const outcome = await runAs(actor, async (ctx) => {
    const r = await repo.cancelPendingBan(ctx, parsed.banId, parsed.expectedVersion);
    if (r.outcome !== 'ended') throw outcomeError(r, target, timeZone);
    await audit(ctx, {
      action: 'user.ban-cancelled',
      targetType: 'user',
      targetId: target.row.id,
      data: { banId: parsed.banId, targetRole: target.role },
    });
    return r;
  });
  await announceUserChanged(target.row.id, isStaffRole(target.role), now);
  await send([endedEvent(outcome, 'cancelled', now)]);
  return {
    banId: parsed.banId,
    version: Number(outcome.version ?? 0),
    noticeWords: NOTICES.cancelled(target.row.name, target.firstName),
  };
}

export async function liftBan(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<EndResult> {
  const parsed = liftBanInput.parse(input);
  const { target } = await targetOfBan(actor, parsed.banId);
  check(actor, target, 'lift', now);
  const timeZone = await zoneAt(now);
  await stepUp(actor, parsed.stepUp, now);
  const outcome = await runAs(actor, async (ctx) => {
    const r = await repo.liftBan(ctx, parsed.banId, parsed.expectedVersion, parsed.note ?? null);
    if (r.outcome !== 'ended') throw outcomeError(r, target, timeZone);
    await audit(ctx, {
      action: 'user.unbanned',
      targetType: 'user',
      targetId: target.row.id,
      data: { banId: parsed.banId, targetRole: target.role, noteGiven: Boolean(parsed.note) },
    });
    return r;
  });
  await announceUserChanged(target.row.id, isStaffRole(target.role), now);
  await send([endedEvent(outcome, 'lifted', now)]);
  return {
    banId: parsed.banId,
    version: Number(outcome.version ?? 0),
    noticeWords: NOTICES.lifted(target.row.name, target.firstName, receivesEmail(target.row)),
  };
}

export async function changeBan(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<EndResult> {
  const parsed = changeBanInput.parse(input);
  const { ban, target } = await targetOfBan(actor, parsed.banId);
  check(actor, target, 'change', now);
  const timeZone = await zoneAt(now);
  const endsAt = endsAtFor(parsed.duration, now, timeZone);
  const unchangedEnd = endsAt && ban.endsAt && endsAt.getTime() === ban.endsAt.getTime();
  const problem = unchangedEnd ? null : endProblem(endsAt, now, usersTimings().minLeadMinutes);
  if (problem) throw endFieldError(problem, true);
  const reason = parsed.reason === undefined ? ban.reason : (parsed.reason ?? null);
  await stepUp(actor, parsed.stepUp, now);
  const outcome = await runAs(actor, async (ctx) => {
    const r = await repo.changeBan(ctx, parsed.banId, parsed.expectedVersion, {
      reason,
      endsAt: endsAt?.toISOString() ?? null,
      note: parsed.note ?? null,
    });
    if (r.outcome !== 'changed-ban') throw outcomeError(r, target, timeZone);
    await audit(ctx, {
      action: 'user.ban-changed',
      targetType: 'user',
      targetId: target.row.id,
      data: {
        banId: parsed.banId,
        targetRole: target.role,
        endsAtFrom: ban.endsAt?.toISOString() ?? null,
        endsAtTo: endsAt?.toISOString() ?? null,
        reasonChanged: r.reasonChanged === true,
        noteGiven: Boolean(parsed.note),
      },
    });
    return r;
  });
  const banVersion = Number(outcome.banVersion ?? 0);
  const events: Parameters<typeof inngest.send>[0][] = [];
  if (outcome.endsChanged === true && endsAt) {
    events.push(
      userBanScheduled.create(
        { banId: parsed.banId, version: banVersion, endsAt: endsAt.toISOString() },
        { id: `user-ban-scheduled-${parsed.banId}-${banVersion}` },
      ),
    );
  }
  if (receivesEmail(target.row)) {
    events.push(
      emailEvent(target.row.id, parsed.banId, 'changed', `${parsed.banId}-v${banVersion}`),
    );
  }
  await announceUserChanged(target.row.id, isStaffRole(target.role), now);
  await send(events);
  const emailed = receivesEmail(target.row);
  return {
    banId: parsed.banId,
    version: Number(outcome.version ?? 0),
    noticeWords:
      outcome.endsChanged === true
        ? NOTICES.ends(
            target.row.name,
            target.firstName,
            endsAt ? dateTimeWords(endsAt, timeZone).words : null,
            emailed,
          )
        : NOTICES.reason(target.row.name, target.firstName, emailed),
  };
}

// ------------------------------------------------------------------ sign out everywhere (A96)

export async function signOutEverywhere(actor: UserActor, input: unknown, now = new Date()) {
  const parsed = signOutEverywhereInput.parse(input);
  const target = await loadTarget(actor, parsed.userId);
  check(actor, target, 'sign-out', now);
  const timeZone = await zoneAt(now);
  const outcome = await runAs(actor, async (ctx) => {
    const r = await repo.signOutEverywhere(ctx, parsed.userId, parsed.expectedVersion);
    if (r.outcome !== 'signed-out') throw outcomeError(r, target, timeZone);
    await audit(ctx, {
      action: 'user.signed-out-everywhere',
      targetType: 'user',
      targetId: parsed.userId,
      data: { targetRole: target.role, sessions: Number(r.sessions ?? 0) },
    });
    return r;
  });
  const partnerId = typeof outcome.partnerId === 'string' ? outcome.partnerId : null;
  await announceSessionEnded(parsed.userId, partnerId, now);
  await announceUserChanged(parsed.userId, isStaffRole(target.role), now);
  const events: Parameters<typeof inngest.send>[0][] = [
    userSessionsEnded.create(
      {
        userId: parsed.userId,
        cause: 'sign-out-everywhere',
        eventId: parsed.idempotencyKey,
        partnerId,
        at: now.toISOString(),
      },
      { id: `user-sessions-ended-${parsed.idempotencyKey}` },
    ),
  ];
  if (receivesEmail(target.row)) {
    events.push(emailEvent(parsed.userId, null, 'signed-out-everywhere', parsed.idempotencyKey));
  }
  await send(events);
  return {
    version: Number(outcome.version ?? 0),
    noticeWords: NOTICES.signedOut(target.row.name, target.firstName, receivesEmail(target.row)),
  };
}

// ------------------------------------------------------------------ role changes (A97)

export async function changeRole(actor: UserActor, input: unknown, now = new Date()) {
  const parsed = changeRoleInput.parse(input);
  const target = await loadTarget(actor, parsed.userId);
  check(actor, target, 'change-role', now);
  if (target.role === parsed.role) {
    throw new AppError('ROLE_CHANGE_REFUSED', 'Choose a different role.', 409, {
      details: { words: 'Choose a different role.', why: 'same-role' },
    });
  }
  if (leavesNoAdmin(target.facts, parsed.role)) {
    throw new AppError('LAST_ADMIN', REFUSAL_WORDS.lastAdmin, 409, {
      details: { words: REFUSAL_WORDS.lastAdmin },
    });
  }
  const timeZone = await zoneAt(now);
  await stepUp(actor, parsed.stepUp, now);
  const outcome = await runAs(actor, async (ctx) => {
    const r = await repo.changeRole(
      ctx,
      parsed.userId,
      target.role,
      parsed.role,
      parsed.expectedVersion,
    );
    if (r.outcome !== 'role-changed') throw outcomeError(r, target, timeZone);
    await audit(ctx, {
      action: 'user.role-changed',
      targetType: 'user',
      targetId: parsed.userId,
      data: { from: target.role, to: parsed.role, sessions: Number(r.sessions ?? 0) },
    });
    return r;
  });
  const wasStaff = isStaffRole(target.role);
  const nowStaff = isStaffRole(parsed.role);
  await announceSessionEnded(parsed.userId, null, now);
  await announceUserChanged(parsed.userId, wasStaff, now);
  if (wasStaff !== nowStaff) await announceUserChanged(parsed.userId, nowStaff, now);
  const kind: UserEmailKind =
    !wasStaff && nowStaff
      ? 'staff-access-granted'
      : wasStaff && !nowStaff
        ? 'staff-access-removed'
        : 'staff-role-changed';
  const events: Parameters<typeof inngest.send>[0][] = [
    userSessionsEnded.create(
      {
        userId: parsed.userId,
        cause: 'role',
        eventId: parsed.idempotencyKey,
        partnerId: null,
        at: now.toISOString(),
      },
      { id: `user-sessions-ended-${parsed.idempotencyKey}` },
    ),
  ];
  if (receivesEmail(target.row))
    events.push(emailEvent(parsed.userId, null, kind, parsed.idempotencyKey));
  await send(events);
  const releasedCaseIds = Array.isArray(outcome.caseIds) ? outcome.caseIds.map(String) : [];
  await announceReleasedCases(releasedCaseIds);
  return {
    version: Number(outcome.version ?? 0),
    releasedCaseIds,
    noticeWords: NOTICES.role(
      target.row.name,
      target.firstName,
      ROLE_NAME[parsed.role],
      receivesEmail(target.row),
    ),
  };
}
