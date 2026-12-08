import 'server-only';
import { v7 as uuidv7 } from 'uuid';
import { formatPrice } from '@/lib/format';
import type { Permission } from '@/server/auth/roles';
import { requirePermission, type UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import { AppError, forbidden, invalidInput, notFound } from '@/server/errors';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { parseAmountText } from '@/server/modules/earnings/schema';
import { adjustEarnings } from '@/server/modules/earnings/service';
import { notifyIn } from '@/server/modules/notifications/service';
import { cardLabel } from '@/server/modules/orders/text';
import { suspendPartner } from '@/server/modules/partners/review-service';
import { passStepUp, stepUpFreshUntilFor } from '@/server/modules/staff/service';
import { banUser } from '@/server/modules/users/service';
import { paymentGateway } from '@/server/payments/stripe';
import { type StoreClock, storeClock } from './clock';
import { newCreditCode } from './credit-code';
import { type SupportEffect, runSupportEffects } from './effects';
import { caseChanged } from './help';
import * as repo from './repo';
import { outcomeText } from './repo';
import {
  cardState,
  choiceCents,
  decisionOutcome,
  dishFigure,
  halfOf,
  lateFigure,
  type MoneyRoute,
  paidCentsOf,
  routeOf,
  supportTimings,
  warningProblem,
} from './rules';
import {
  addCaseNoteInput,
  answerOrderHelpInput,
  askAdminInput,
  askCustomerInput,
  assignCaseInput,
  type CaseActionResult,
  type CaseStatus,
  CASE_STATUSES,
  closeIncidentInput,
  creditInsteadInput,
  decideCourierReportInput,
  decideRefundInput,
  openRefundDialogInput,
  type RefundDecisionResult,
  type RefundDialogOpening,
  releaseCaseInput,
  refundFromOrderInput,
  removeCreditInput,
  replyCaseInput,
  retryAutoRefundInput,
  retryRefundInput,
  SUPPORT_LIMITS,
  takeCaseInput,
} from './schema';
import {
  CANT_CANCEL_WORDS,
  closeMessageWords,
  NOTICES,
  PRESET_WORDS,
  PROBLEM_WORDS,
  REJECT_WORDS,
  REMOVED_REASON_WORDS,
  boardNoticeOf,
  expiresOnWords,
  heldWords,
  moneyChangedWords,
} from './text';

/*
 * Staff's side of F10 (contract §2, §6, §7): taking and working a case, refund decisions with
 * their money (credit, a card refund, a sample), retries and credit instead, removing credit,
 * reports about couriers (warn, suspend), couriers' reports (close, with pay) and order help.
 * Every write checks the permission again, the code step for money, then calls one database
 * function that re-checks the role, the state, the version and the money under row locks.
 */

const DEMO_READ_ONLY = 'Read-only in the demo';
const READ_CASE: Permission = { support: ['read-case'] };
const DECIDE_REFUND: Permission = { support: ['decide-refund'] };
const RESOLVE_REPORT: Permission = { support: ['resolve-report'] };
const MINUTE = 60_000;

const staff = (permission: Permission) =>
  requirePermission(permission, { write: true, demoMessage: DEMO_READ_ONLY });

const asStatus = (value: unknown): CaseStatus =>
  CASE_STATUSES.find((status) => status === value) ?? 'SENT';

const isUniqueClash = (error: unknown) =>
  error instanceof Error && /coupons_code_key|unique constraint/i.test(error.message);

/** Retries a whole write once more when a fresh credit code met an existing one (60 bits). */
async function withFreshCode<T>(work: (code: string) => Promise<T>, attempt = 0): Promise<T> {
  try {
    return await work(newCreditCode());
  } catch (error) {
    if (!isUniqueClash(error) || attempt >= 2) throw error;
    return withFreshCode(work, attempt + 1);
  }
}

function staffRefusal(outcome: repo.Outcome, clock: StoreClock): AppError {
  switch (outcome.outcome) {
    case 'changed':
      return caseChanged(outcome, clock, 'staff');
    case 'held': {
      const name = typeof outcome.holderName === 'string' ? outcome.holderName : 'Someone';
      return new AppError('CASE_HELD', heldWords(name), 409, {
        details: {
          holderName: name,
          since: typeof outcome.since === 'string' ? `${outcome.since}Z` : null,
          idle: false,
        },
      });
    }
    case 'own-case':
      return forbidden("You can't decide a case you filed.");
    case 'not-allowed':
      return forbidden();
    case 'over-cap':
      return new AppError('LIMIT_SUPPORT_REFUND', 'Approvals over $100.00 need an admin.', 403, {
        details: { capCents: SUPPORT_LIMITS.supportCapCents },
      });
    case 'money-changed': {
      const cents = Number(outcome.refundableNowCents ?? 0);
      const words = moneyChangedWords(cents);
      return new AppError('MONEY_CHANGED', words, 409, {
        details: { refundableNowCents: cents, words },
      });
    }
    case 'disputed': {
      const words =
        "This payment is disputed with the bank, so it can't be refunded or credited here.";
      return new AppError('ORDER_DISPUTED', words, 409, { details: { words } });
    }
    case 'bad-assignee':
      return invalidInput('Choose a staff member who can work this case.', {
        assigneeId: ['Choose a staff member who can work this case.'],
      });
    case 'exists':
      return new AppError(
        'HELP_ALREADY_REQUESTED',
        'The customer already has a request open. Decide it instead.',
        409,
        {
          details: { caseId: outcomeText(outcome.caseId, '') },
        },
      );
    case 'not-offered':
      return new AppError('HELP_NOT_OFFERED', "This isn't available for this order.", 409, {
        details: { why: outcomeText(outcome.why, '') },
      });
    case 'bad-lines':
      return invalidInput('Check the lines.', { lines: ['Check the lines.'] });
    case 'credit-given':
      return new AppError(
        'HELP_NOT_OFFERED',
        "Credit was given instead, so there's no card refund to retry.",
        409,
        { details: { why: 'credit-given' } },
      );
    case 'not-found':
    default:
      return notFound('That case');
  }
}

/**
 * A82.4: the hourly money stop, inside the money action's transaction and serialized per staff
 * member. Refuses the 61st money action in an hour; returns how many came before this one.
 */
async function moneyStop(ctx: DbContext, actor: UserActor, now: Date): Promise<number> {
  const burst = await repo.countMoneyActions(
    ctx,
    actor.userId,
    new Date(now.getTime() - 60 * MINUTE),
  );
  if (burst + 1 >= SUPPORT_LIMITS.moneyStopAt) {
    throw new AppError(
      'LIMIT_REACHED',
      "You've approved 60 refunds this hour. Ask an admin to take over.",
      409,
      { details: { which: 'money-hourly' } },
    );
  }
  return burst;
}

/** A82.4: the 21st money action in an hour raises an alert (after the commit). */
function alertMoneyBurst(actor: UserActor, burst: number) {
  if (burst + 1 === SUPPORT_LIMITS.moneyAlertAt) {
    logger.error(
      { userId: actor.userId, alert: 'support-money-burst', count: burst + 1 },
      'one account is making many money changes',
    );
  }
}

/** A82.1: a fresh code when the last one is more than 10 minutes old. True when one was checked. */
async function ensureStepUp(
  actor: UserActor,
  code: unknown,
  now: Date,
  action: 'refund' | 'partner' | 'earnings' = 'refund',
): Promise<boolean> {
  const fresh = await stepUpFreshUntilFor(actor, now);
  if (fresh && fresh.getTime() > now.getTime()) return false;
  await passStepUp(actor, code, now, action);
  return true;
}

const unavailable = () =>
  new AppError(
    'UNAVAILABLE',
    "We can't reach Stripe right now, so we can't check what's left to refund. Try again in a minute.",
    503,
  );

interface LiveMoney {
  route: MoneyRoute;
  paidCents: number;
  externalCents: number;
}

/** M2.1: what was paid and what Stripe holds refunded that isn't ours, read live for cards. */
async function liveMoney(order: repo.HelpOrderRow): Promise<LiveMoney> {
  const facts = {
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    status: order.status,
    totalCents: order.totalCents,
    hasPaymentIntent: order.stripePaymentIntentId !== null,
    demo: order.user.isDemo,
  };
  const route = routeOf(facts);
  if (route !== 'card' || !order.stripePaymentIntentId) {
    return { route, paidCents: paidCentsOf(facts, null), externalCents: 0 };
  }
  const gateway = paymentGateway();
  if (!gateway) throw unavailable();
  try {
    const intent = await gateway.retrieveIntent(order.stripePaymentIntentId);
    const refunds = await gateway.listRefunds(order.stripePaymentIntentId);
    const externalCents = refunds
      .filter(
        (refund) =>
          !refund.refundPaymentId && refund.status !== 'failed' && refund.status !== 'canceled',
      )
      .reduce((sum, refund) => sum + refund.amountCents, 0);
    return { route, paidCents: paidCentsOf(facts, intent.amountReceivedCents), externalCents };
  } catch (error) {
    logger.warn({ err: error, orderId: order.id }, 'could not read the payment at Stripe');
    throw unavailable();
  }
}

const cardWordsOf = (order: repo.HelpOrderRow) =>
  order.cardBrand && order.cardLast4 ? cardLabel(order.cardBrand, order.cardLast4) : null;

function result(
  outcome: repo.Outcome,
  caseId: string,
  boardNotice: string | null = null,
): CaseActionResult {
  return {
    caseId,
    version: Number(outcome.version ?? 0),
    status: asStatus(outcome.status),
    replayed: outcome.outcome === 'replayed',
    boardNotice,
  };
}

async function announce(caseId: string, extra: SupportEffect[] = []) {
  const notice = await runAs({ kind: 'system', reason: 'support ping' }, (ctx) =>
    repo.findCaseNotice(ctx, caseId),
  );
  await runSupportEffects([
    ...(notice
      ? [
          {
            kind: 'announce' as const,
            ping: {
              caseId,
              kind: notice.kind,
              urgent: notice.urgent,
              pool: notice.pool,
              orderId: notice.orderId,
              partnerId: notice.partnerId,
              customerVisible: notice.kind === 'REFUND' || notice.kind === 'ORDER_HELP',
            },
          },
        ]
      : []),
    ...extra,
  ]);
}

async function caseVersion(ctx: DbContext, caseId: string) {
  return (await repo.findCaseOwner(ctx, caseId))?.version ?? 0;
}

// ------------------------------------------------------------------ working a case (A71, A74)

export async function takeCase(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = takeCaseInput.parse(input);
  await staff(READ_CASE);
  const clock = await storeClock(now);
  const done = await runAs(actor, async (ctx) => {
    const outcome = await repo.takeCase(
      ctx,
      parsed.caseId,
      parsed.caseVersion,
      parsed.takeOver,
      SUPPORT_LIMITS.idleMinutes,
    );
    if (outcome.outcome !== 'ok') return { outcome, saved: null };
    await audit(ctx, {
      action: 'support.case-taken',
      targetType: 'support_case',
      targetId: parsed.caseId,
      data: { caseId: parsed.caseId, takeOver: typeof outcome.previousHolder === 'string' },
    });
    const previous = typeof outcome.previousHolder === 'string' ? outcome.previousHolder : null;
    const owner = await repo.findCaseOwner(ctx, parsed.caseId);
    const notice = previous ? await repo.findCaseNotice(ctx, parsed.caseId) : null;
    const saved =
      previous && notice
        ? await notifyIn(ctx, {
            userId: previous,
            type: 'support.taken-over',
            ...NOTICES.takenOver(notice.staff?.holderName ?? 'A colleague', Number(notice.number)),
            link: `/admin/support/${parsed.caseId}`,
          })
        : null;
    return { outcome: { ...outcome, version: owner?.version ?? 0, status: owner?.status }, saved };
  });
  if (done.outcome.outcome !== 'ok') throw staffRefusal(done.outcome, clock);
  await announce(parsed.caseId, done.saved ? [{ kind: 'saved-notice', saved: done.saved }] : []);
  return result(done.outcome, parsed.caseId);
}

export async function releaseCase(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = releaseCaseInput.parse(input);
  await staff(READ_CASE);
  const clock = await storeClock(now);
  const outcome = await runAs(actor, async (ctx) => {
    const out = await repo.releaseCase(ctx, parsed.caseId, parsed.caseVersion);
    return out.outcome === 'ok' ? { ...out, version: await caseVersion(ctx, parsed.caseId) } : out;
  });
  if (outcome.outcome !== 'ok') throw staffRefusal(outcome, clock);
  await announce(parsed.caseId);
  return result(outcome, parsed.caseId);
}

export async function assignCase(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = assignCaseInput.parse(input);
  await staff({ support: ['assign'] });
  const clock = await storeClock(now);
  const done = await runAs(actor, async (ctx) => {
    const outcome = await repo.assignCase(
      ctx,
      parsed.caseId,
      parsed.caseVersion,
      parsed.assigneeId,
    );
    if (outcome.outcome !== 'ok') return { outcome, saved: null };
    await audit(ctx, {
      action: 'support.case-assigned',
      targetType: 'support_case',
      targetId: parsed.caseId,
      data: { caseId: parsed.caseId, assigneeId: parsed.assigneeId },
    });
    const notice = await repo.findCaseNotice(ctx, parsed.caseId);
    const saved =
      parsed.assigneeId === actor.userId || !notice
        ? null
        : await notifyIn(ctx, {
            userId: parsed.assigneeId,
            type: 'support.assigned',
            ...NOTICES.assigned('Foodz Admin', Number(notice.number)),
            link: `/admin/support/${parsed.caseId}`,
          });
    return { outcome: { ...outcome, version: await caseVersion(ctx, parsed.caseId) }, saved };
  });
  if (done.outcome.outcome !== 'ok') throw staffRefusal(done.outcome, clock);
  await announce(parsed.caseId, done.saved ? [{ kind: 'saved-notice', saved: done.saved }] : []);
  return result(done.outcome, parsed.caseId);
}

/** A73.6, A80.3: "Ask an admin": unassigned, on the admins' list. */
export async function askAdmin(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = askAdminInput.parse(input);
  await staff(READ_CASE);
  const clock = await storeClock(now);
  const outcome = await runAs(actor, async (ctx) => {
    const out = await repo.markNeedsAdmin(ctx, parsed.caseId, parsed.caseVersion);
    if (out.outcome !== 'ok') return out;
    await audit(ctx, {
      action: 'support.needs-admin',
      targetType: 'support_case',
      targetId: parsed.caseId,
      data: { caseId: parsed.caseId },
    });
    return { ...out, version: await caseVersion(ctx, parsed.caseId) };
  });
  if (outcome.outcome !== 'ok') throw staffRefusal(outcome, clock);
  await announce(parsed.caseId);
  return result(outcome, parsed.caseId);
}

/** A74.1: a question for the customer; the clock stops until she replies. */
export async function askCustomer(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = askCustomerInput.parse(input);
  await staff(DECIDE_REFUND);
  const clock = await storeClock(now);
  const done = await runAs(actor, async (ctx) => {
    const question = parsed.askForPhoto
      ? `${parsed.question} A photo would help.`
      : parsed.question;
    const outcome = await repo.askCustomer(ctx, {
      caseId: parsed.caseId,
      version: parsed.caseVersion,
      question,
      askForPhoto: parsed.askForPhoto,
      takeOver: parsed.takeOver,
      idle: SUPPORT_LIMITS.idleMinutes,
    });
    if (outcome.outcome !== 'ok') return { outcome, saved: null, notice: null };
    await audit(ctx, {
      action: 'support.info-requested',
      targetType: 'support_case',
      targetId: parsed.caseId,
      data: { caseId: parsed.caseId, askedForPhoto: parsed.askForPhoto },
    });
    const notice = await repo.findCaseNotice(ctx, parsed.caseId);
    const saved = notice?.customerId
      ? await notifyIn(ctx, {
          userId: notice.customerId,
          type: 'help.more-info',
          ...NOTICES.moreInfo(notice.order.number),
          link: `/orders/${notice.orderId}/help`,
          order: { orderId: notice.orderId, orderNumber: notice.order.number, status: 'help' },
        })
      : null;
    const merged: repo.Outcome = {
      ...outcome,
      version: await caseVersion(ctx, parsed.caseId),
      status: 'NEEDS_INFO',
    };
    return { outcome: merged, saved, notice };
  });
  if (done.outcome.outcome !== 'ok') throw staffRefusal(done.outcome, clock);
  const askedAt =
    typeof done.outcome.askedAt === 'string'
      ? new Date(`${done.outcome.askedAt}Z`).toISOString()
      : now.toISOString();
  await announce(parsed.caseId, [
    ...(done.saved ? [{ kind: 'saved-notice' as const, saved: done.saved }] : []),
    { kind: 'info', caseId: parsed.caseId, askedAt },
    ...(done.notice?.pool === 'REAL'
      ? [
          {
            kind: 'email' as const,
            caseId: parsed.caseId,
            email: 'more-info' as const,
            change: String(Date.parse(askedAt)),
          },
        ]
      : []),
  ]);
  return result(done.outcome, parsed.caseId);
}

/** A74.3: a message to the customer without deciding. */
export async function replyCase(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = replyCaseInput.parse(input);
  await staff(READ_CASE);
  const clock = await storeClock(now);
  const done = await runAs(actor, async (ctx) => {
    const outcome = await repo.replyCase(ctx, {
      caseId: parsed.caseId,
      version: parsed.caseVersion,
      body: parsed.text,
      takeOver: parsed.takeOver,
      idle: SUPPORT_LIMITS.idleMinutes,
    });
    if (outcome.outcome !== 'ok') return { outcome, saved: null };
    const notice = await repo.findCaseNotice(ctx, parsed.caseId);
    const saved = notice?.customerId
      ? await notifyIn(ctx, {
          userId: notice.customerId,
          type: 'help.answered',
          ...NOTICES.answered(notice.order.number),
          link: `/orders/${notice.orderId}/help`,
          order: { orderId: notice.orderId, orderNumber: notice.order.number, status: 'help' },
        })
      : null;
    return { outcome: { ...outcome, version: await caseVersion(ctx, parsed.caseId) }, saved };
  });
  if (done.outcome.outcome !== 'ok') throw staffRefusal(done.outcome, clock);
  await announce(parsed.caseId, done.saved ? [{ kind: 'saved-notice', saved: done.saved }] : []);
  return result(done.outcome, parsed.caseId);
}

/** A72.5: an internal note; any SUPPORT or ADMIN, no holder or version needed. */
export async function addCaseNote(actor: UserActor, input: unknown): Promise<{ noteId: string }> {
  const parsed = addCaseNoteInput.parse(input);
  await staff(READ_CASE);
  const outcome = await runAs(actor, (ctx) => repo.addCaseNote(ctx, parsed.caseId, parsed.text));
  if (outcome.outcome !== 'done') throw notFound('That case');
  return { noteId: outcomeText(outcome.noteId, '') };
}

// ------------------------------------------------------------------ refund decisions (A73)

interface PlannedRefund {
  lines: {
    requestLineId: string | null;
    kind: string;
    orderItemId: string | null;
    choice: string | null;
    figureCents: number;
    approvedCents: number;
    addedReason: string | null;
  }[];
  totalCents: number;
  outcome: 'approved' | 'part-approved' | 'rejected' | 'nothing-owed';
  status: 'APPROVED' | 'PART_APPROVED' | 'REJECTED' | 'CLOSED';
}

type ParsedDecision = ReturnType<typeof decideRefundInput.parse>;

function fullDishFigure(
  order: repo.HelpOrderRow,
  itemId: string,
  taxRateBps: number,
): number | null {
  const item = order.items.find((candidate) => candidate.id === itemId);
  if (!item) return null;
  const eligible = order.items
    .filter((line) => line.promoEligible)
    .reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
  return dishFigure({
    unitPriceCents: item.unitPriceCents,
    count: item.quantity,
    promoEligible: item.promoEligible,
    eligibleCents: eligible,
    discountCents: order.discountCents,
    taxRateBps,
  });
}

function planDecision(
  row: repo.DecisionCaseRow,
  parsed: ParsedDecision,
  taxRateBps: number,
): PlannedRefund {
  if (parsed.mode === 'nothing-owed') {
    const nothing =
      row.refundRequest?.requestKind === 'never-arrived' && row.refundRequest.paidCourier === false;
    if (!nothing)
      throw invalidInput(
        "Only a never-arrived request the customer didn't pay for closes with nothing owed.",
      );
    return { lines: [], totalCents: 0, outcome: 'nothing-owed', status: 'CLOSED' };
  }
  const chosen = new Map(parsed.lines.map((line) => [line.lineId, line]));
  const asked = row.requestLines.map((line) => {
    const choice = chosen.get(line.id);
    const cents = choiceCents(choice?.choice ?? 'none', line.figureCents, choice?.otherCents);
    if (cents === null) {
      throw invalidInput('Enter an amount up to the figure.', {
        lines: ['Enter an amount up to the figure.'],
      });
    }
    return {
      requestLineId: line.id,
      kind: line.kind,
      orderItemId: line.orderItemId,
      choice: choice?.choice ?? 'none',
      figureCents: line.figureCents,
      approvedCents: cents,
      addedReason: null,
    };
  });
  if (
    parsed.lines.some((line) => !row.requestLines.some((candidate) => candidate.id === line.lineId))
  ) {
    throw invalidInput('Check the lines.', { lines: ['Check the lines.'] });
  }
  const order = row.order;
  const askedItems = new Set(row.requestLines.map((line) => line.orderItemId));
  const added = parsed.added.map((line) => {
    let cap: number | null = null;
    if (line.kind === 'delivery-fee') cap = lateFigure(order);
    else if (line.kind === 'tip') cap = order.tipCents;
    else if (line.orderItemId && !askedItems.has(line.orderItemId))
      cap = fullDishFigure(order, line.orderItemId, taxRateBps);
    if (cap === null || line.cents > cap) {
      throw invalidInput('That line is more than it cost.', {
        added: ['That line is more than it cost.'],
      });
    }
    return {
      requestLineId: null,
      kind: line.kind === 'dish' ? 'extra-dish' : line.kind,
      orderItemId: line.orderItemId ?? null,
      choice: null,
      figureCents: cap,
      approvedCents: line.cents,
      addedReason: line.reason,
    };
  });
  const lines = [...asked, ...added];
  const verdict = decisionOutcome(
    lines.map((line) => ({
      figureCents: line.figureCents,
      approvedCents: line.approvedCents,
      added: line.requestLineId === null,
    })),
  );
  if (verdict.outcome === 'rejected' && !parsed.rejectReason) {
    throw invalidInput('Choose a reason the customer will see.', {
      rejectReason: ['Choose a reason the customer will see.'],
    });
  }
  return {
    lines,
    totalCents: verdict.totalCents,
    outcome: verdict.outcome,
    status: verdict.status,
  };
}

function customerMessage(parsed: ParsedDecision, plan: PlannedRefund): string | null {
  if (plan.outcome === 'rejected') {
    return parsed.rejectReason === 'other'
      ? (parsed.rejectMessage ?? null)
      : (parsed.rejectMessage ?? null);
  }
  const preset = parsed.message?.preset ? PRESET_WORDS[parsed.message.preset] : null;
  return [preset, parsed.message?.text].filter(Boolean).join(' ') || null;
}

/** Opening the Decide dialog (A73.1, A76.1): every figure and cap from the server. */
export async function openRefundDialog(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<RefundDialogOpening> {
  const parsed = openRefundDialogInput.parse(input);
  const viewer = await requirePermission(DECIDE_REFUND, { write: false });
  const clock = await storeClock(now);
  if (!('caseId' in parsed)) throw notFound('That case');
  const loaded = await runAs(actor, async (ctx) => ({
    row: await repo.findCaseForDecision(ctx, parsed.caseId),
    store: await repo.findStore(ctx),
  }));
  const row = loaded.row;
  if (!row || row.kind !== 'REFUND') throw notFound('That case');
  const order = row.order;
  const taxRateBps = order.taxRateBps ?? loaded.store?.taxRateBps ?? 700;
  const money = viewer.isDemo
    ? { route: 'demo' as MoneyRoute, paidCents: order.totalCents, externalCents: 0 }
    : await liveMoney(order);
  const ours = await runAs(actor, (ctx) => repo.oursRefundedCents(ctx, order.id));
  const refundable = Math.max(
    0,
    money.paidCents - money.externalCents - ours - order.creditedCents,
  );
  const fresh = await stepUpFreshUntilFor(actor, now);
  const ends = await runAs(actor, (ctx) => repo.creditEndsAt(ctx, supportTimings().creditMonths));
  const askedItems = new Set(row.requestLines.map((line) => line.orderItemId));
  return {
    idempotencyKey: uuidv7(),
    mode: 'case',
    caseId: row.id,
    caseVersion: row.version,
    orderId: order.id,
    refundableNowCents: refundable,
    paidCents: money.paidCents,
    route: money.route,
    whereWords:
      money.route === 'card'
        ? `Back to ${cardWordsOf(order) ?? 'the card'}`
        : `As Foodz credit, expires ${expiresOnWords(ends, clock.timeZone)}`,
    creditExpiresOnWords: expiresOnWords(ends, clock.timeZone),
    creditInsteadOffered: money.route === 'card',
    lines: row.requestLines.map((line) => {
      const item = order.items.find((candidate) => candidate.id === line.orderItemId);
      return {
        lineId: line.id,
        orderItemId: line.orderItemId,
        title: item?.title ?? (line.kind === 'delivery-fee' ? 'Delivery fee' : 'Whole order'),
        problemWords: Object.hasOwn(PROBLEM_WORDS, line.problem)
          ? (Object.entries(PROBLEM_WORDS).find(([key]) => key === line.problem)?.[1] ??
            line.problem)
          : line.problem,
        countWords: item ? `${line.count} of ${item.quantity}` : '',
        figureCents: line.figureCents,
        halfCents: halfOf(line.figureCents),
        perCountCents: [],
      };
    }),
    addable: {
      deliveryFeeCents: lateFigure(order),
      tipCents: order.tipCents,
      dishes: order.items
        .filter((item) => !askedItems.has(item.id))
        .map((item) => ({
          orderItemId: item.id,
          title: item.title,
          figureCents: fullDishFigure(order, item.id, taxRateBps) ?? 0,
        })),
    },
    capCents: viewer.role === 'support' ? SUPPORT_LIMITS.supportCapCents : null,
    stepUpRequired: !fresh || fresh.getTime() <= now.getTime(),
    nothingOwed:
      row.refundRequest?.requestKind === 'never-arrived' && row.refundRequest.paidCourier === false,
    presets: Object.entries(PRESET_WORDS).map(([key, words]) => ({ key, words })),
    rejectReasons: Object.entries(REJECT_WORDS).map(([key, words]) => ({
      key,
      words: words || 'Other',
    })),
    whyNot: null,
  };
}

/** A73: approve all, part or nothing; the money moves once (M2, M3, M5). */
export async function decideRefund(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<RefundDecisionResult> {
  const parsed = decideRefundInput.parse(input);
  const viewer = await staff(DECIDE_REFUND);
  const clock = await storeClock(now);
  const timings = supportTimings();
  const peek = await runAs(actor, async (ctx) => ({
    row: await repo.findCaseForDecision(ctx, parsed.caseId),
    store: await repo.findStore(ctx),
  }));
  const row = peek.row;
  if (!row || row.kind !== 'REFUND') throw notFound('That case');
  if (row.customerId === actor.userId) throw forbidden("You can't decide a case you filed.");
  const order = row.order;
  const taxRateBps = order.taxRateBps ?? peek.store?.taxRateBps ?? 700;
  const plan = planDecision(row, parsed, taxRateBps);
  if (viewer.role === 'support' && plan.totalCents > SUPPORT_LIMITS.supportCapCents) {
    throw new AppError('LIMIT_SUPPORT_REFUND', 'Approvals over $100.00 need an admin.', 403, {
      details: { capCents: SUPPORT_LIMITS.supportCapCents, totalCents: plan.totalCents },
    });
  }
  const money =
    plan.totalCents > 0
      ? await liveMoney(order)
      : {
          route: routeOf({
            paymentMethod: order.paymentMethod,
            paymentStatus: order.paymentStatus,
            status: order.status,
            totalCents: order.totalCents,
            hasPaymentIntent: order.stripePaymentIntentId !== null,
            demo: order.user.isDemo,
          }),
          paidCents: 0,
          externalCents: 0,
        };
  const creditRoute =
    money.route === 'credit' || money.route === 'demo' || parsed.creditInstead !== undefined;
  const route =
    plan.totalCents === 0
      ? 'none'
      : creditRoute
        ? money.route === 'card' || money.route === 'sample'
          ? 'credit-instead'
          : 'credit'
        : money.route === 'sample'
          ? 'sample'
          : 'card';
  const steppedUp = plan.totalCents > 0 ? await ensureStepUp(actor, parsed.stepUp, now) : false;
  const message = customerMessage(parsed, plan);

  const done = await withFreshCode((code) =>
    runAs(actor, async (ctx) => {
      const burst = plan.totalCents > 0 ? await moneyStop(ctx, actor, now) : 0;
      const ends = await repo.creditEndsAt(ctx, timings.creditMonths);
      const outcome = await repo.decideRefund(
        ctx,
        parsed.caseId,
        parsed.idempotencyKey,
        parsed.caseVersion,
        {
          outcome: plan.outcome,
          status: plan.status,
          total: plan.totalCents,
          route,
          reasonCode: plan.outcome === 'rejected' ? (parsed.rejectReason ?? null) : null,
          message,
          staffNote: parsed.staffNote ?? parsed.creditInstead?.note ?? null,
          stepUp: steppedUp,
          takeOver: parsed.takeOver,
          idleMinutes: SUPPORT_LIMITS.idleMinutes,
          paidCents: money.paidCents,
          externalCents: money.externalCents,
          refundKey: `refund-${order.id}-case-${row.id}`,
          credit: { code, endsAt: ends.toISOString() },
          lines: plan.lines,
        },
      );
      if (outcome.outcome !== 'decided') return { outcome, saved: null, burst, ends };
      if (plan.outcome === 'rejected') {
        await audit(ctx, {
          action: 'support.refund-rejected',
          targetType: 'support_case',
          targetId: row.id,
          data: { caseId: row.id, orderId: order.id, reason: parsed.rejectReason ?? null },
        });
      } else if (plan.totalCents > 0) {
        await audit(ctx, {
          action: 'support.refund-approved',
          targetType: 'support_case',
          targetId: row.id,
          data: {
            caseId: row.id,
            orderId: order.id,
            cents: plan.totalCents,
            route,
            lines: plan.lines.length,
            stepUp: steppedUp,
          },
        });
        if (route === 'credit' || route === 'credit-instead') {
          await audit(ctx, {
            action: 'support.credit-issued',
            targetType: 'support_case',
            targetId: row.id,
            data: {
              caseId: row.id,
              couponId: outcome.couponId ?? null,
              cents: plan.totalCents,
              expiresOn: ends.toISOString().slice(0, 10),
            },
          });
        }
      }
      const state = cardState({
        status: plan.status,
        outcome: plan.outcome === 'nothing-owed' ? 'nothing-owed' : null,
        reviewed: true,
        route: money.route,
        moneyState:
          route === 'credit' || route === 'credit-instead'
            ? 'credited'
            : route === 'sample'
              ? 'sample'
              : 'pending',
        decisionOutcome: plan.outcome,
      });
      const saved = row.customerId
        ? await notifyIn(ctx, {
            userId: row.customerId,
            type: 'help.decided',
            ...NOTICES.decided(order.number, state),
            link: `/orders/${order.id}/help`,
            order: { orderId: order.id, orderNumber: order.number, status: 'help' },
          })
        : null;
      return { outcome, saved, burst, ends };
    }),
  );
  const outcome = done.outcome;
  if (outcome.outcome === 'replayed') {
    const latest = await runAs(actor, (ctx) => repo.findCaseOwner(ctx, parsed.caseId));
    return {
      caseId: parsed.caseId,
      status: asStatus(latest?.status),
      totalCents: plan.totalCents,
      route,
      credit: null,
      refund: null,
      version: latest?.version ?? 0,
      replayed: true,
      boardNotice: boardNoticeOf(
        route,
        plan.totalCents,
        row.customer?.name ?? null,
        cardWordsOf(order),
      ),
    };
  }
  if (outcome.outcome !== 'decided') throw staffRefusal(outcome, clock);
  if (plan.totalCents > 0) alertMoneyBurst(actor, done.burst);
  const refundPaymentId =
    typeof outcome.refundPaymentId === 'string' ? outcome.refundPaymentId : null;
  await announce(row.id, [
    ...(done.saved ? [{ kind: 'saved-notice' as const, saved: done.saved }] : []),
    ...(refundPaymentId && route === 'card'
      ? [{ kind: 'refund' as const, refundPaymentId, orderId: order.id }]
      : []),
    ...(row.pool === 'REAL'
      ? [{ kind: 'email' as const, caseId: row.id, email: 'decided' as const, change: 'decided' }]
      : []),
  ]);
  return {
    caseId: row.id,
    status: plan.status,
    totalCents: plan.totalCents,
    route,
    credit:
      route === 'credit' || route === 'credit-instead'
        ? { cents: plan.totalCents, expiresOn: expiresOnWords(done.ends, clock.timeZone) }
        : null,
    refund:
      route === 'card' ? { state: 'pending' } : route === 'sample' ? { state: 'sample' } : null,
    version: Number(outcome.version ?? 0),
    replayed: false,
    boardNotice: boardNoticeOf(
      route,
      plan.totalCents,
      row.customer?.name ?? null,
      cardWordsOf(order),
    ),
  };
}

// ------------------------------------------------------------------ when a card refund fails (A77)

/** A77.1: "Try again" with a new key; the failed attempt stays. */
export async function retryRefund(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = retryRefundInput.parse(input);
  await staff({ support: ['decide-refund'], order: ['refund'] });
  const clock = await storeClock(now);
  let alertAfter: number | null = null;
  const row = await runAs(actor, (ctx) => repo.findCaseForDecision(ctx, parsed.caseId));
  if (!row || row.kind !== 'REFUND') throw notFound('That case');
  const money = await liveMoney(row.order);
  const steppedUp = await ensureStepUp(actor, parsed.stepUp, now);
  const outcome = await runAs(actor, async (ctx) => {
    const burst = await moneyStop(ctx, actor, now);
    const out = await repo.retryCaseRefund(
      ctx,
      parsed.caseId,
      parsed.caseVersion,
      money.paidCents,
      money.externalCents,
    );
    if (out.outcome !== 'ok') return out;
    alertAfter = burst;
    await audit(ctx, {
      action: 'support.refund-retried',
      targetType: 'support_case',
      targetId: row.id,
      data: {
        caseId: row.id,
        orderId: row.orderId,
        cents: Number(out.cents ?? 0),
        stepUp: steppedUp,
      },
    });
    return { ...out, version: await caseVersion(ctx, parsed.caseId) };
  });
  if (outcome.outcome !== 'ok') throw staffRefusal(outcome, clock);
  if (alertAfter !== null) alertMoneyBurst(actor, alertAfter);
  const refundPaymentId = outcomeText(outcome.refundPaymentId, '');
  await announce(row.id, [{ kind: 'refund', refundPaymentId, orderId: row.orderId }]);
  return result(
    outcome,
    row.id,
    `Refund of ${formatPrice(Number(outcome.cents ?? 0))} sent to Stripe again.`,
  );
}

/** A77.1: "Give credit instead" for the amount the card couldn't take (S4.5). */
export async function creditInstead(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = creditInsteadInput.parse(input);
  await staff({ support: ['decide-refund'], order: ['refund'] });
  const clock = await storeClock(now);
  const row = await runAs(actor, (ctx) => repo.findCaseForDecision(ctx, parsed.caseId));
  if (!row || row.kind !== 'REFUND') throw notFound('That case');
  // Gate S1: what the card took and what else went back, read live, as for a decision.
  const money = await liveMoney(row.order);
  const steppedUp = await ensureStepUp(actor, parsed.stepUp, now);
  const done = await withFreshCode((code) =>
    runAs(actor, async (ctx) => {
      const burst = await moneyStop(ctx, actor, now);
      const ends = await repo.creditEndsAt(ctx, supportTimings().creditMonths);
      const outcome = await repo.creditInstead(
        ctx,
        parsed.caseId,
        parsed.caseVersion,
        code,
        ends,
        money.paidCents,
        money.externalCents,
      );
      if (outcome.outcome !== 'ok') return { outcome, saved: null, pool: null, burst };
      const cents = Number(outcome.cents ?? 0);
      await audit(ctx, {
        action: 'support.refund-switched-to-credit',
        targetType: 'support_case',
        targetId: parsed.caseId,
        data: { caseId: parsed.caseId, cents, stepUp: steppedUp, hasNote: Boolean(parsed.note) },
      });
      await audit(ctx, {
        action: 'support.credit-issued',
        targetType: 'support_case',
        targetId: parsed.caseId,
        data: { caseId: parsed.caseId, couponId: outcome.couponId ?? null, cents },
      });
      const notice = await repo.findCaseNotice(ctx, parsed.caseId);
      const saved = notice?.customerId
        ? await notifyIn(ctx, {
            userId: notice.customerId,
            type: 'help.credit-instead',
            ...NOTICES.creditInstead(cents),
            link: `/orders/${notice.orderId}/help`,
            order: { orderId: notice.orderId, orderNumber: notice.order.number, status: 'help' },
          })
        : null;
      const merged: repo.Outcome = { ...outcome, version: await caseVersion(ctx, parsed.caseId) };
      return { outcome: merged, saved, pool: notice?.pool ?? null, burst };
    }),
  );
  if (done.outcome.outcome !== 'ok') throw staffRefusal(done.outcome, clock);
  alertMoneyBurst(actor, done.burst);
  await announce(parsed.caseId, [
    ...(done.saved ? [{ kind: 'saved-notice' as const, saved: done.saved }] : []),
    ...(done.pool === 'REAL'
      ? [
          {
            kind: 'email' as const,
            caseId: parsed.caseId,
            email: 'credit-instead' as const,
            change: 'credit',
          },
        ]
      : []),
  ]);
  return result(
    done.outcome,
    parsed.caseId,
    `Gave ${formatPrice(Number(done.outcome.cents ?? 0))} as credit instead.`,
  );
}

// ------------------------------------------------------------------ store credit (A78)

/** A78.2: ADMIN removes an unspent credit; the customer sees why. */
export async function removeCredit(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<{ couponId: string }> {
  const parsed = removeCreditInput.parse(input);
  await staff({ support: ['remove-credit'] });
  const steppedUp = await ensureStepUp(actor, parsed.stepUp, now);
  const done = await runAs(actor, async (ctx) => {
    const burst = await moneyStop(ctx, actor, now);
    const outcome = await repo.removeStoreCredit(
      ctx,
      parsed.couponId,
      parsed.reason,
      parsed.message ?? null,
    );
    if (outcome.outcome !== 'done') return { outcome, saved: null, burst };
    const cents = Number(outcome.cents ?? 0);
    await audit(ctx, {
      action: 'support.credit-removed',
      targetType: 'coupon',
      targetId: parsed.couponId,
      data: { couponId: parsed.couponId, cents, reason: parsed.reason, stepUp: steppedUp },
    });
    const ownerId = typeof outcome.ownerId === 'string' ? outcome.ownerId : null;
    const reasonWords =
      parsed.reason === 'other' && parsed.message
        ? parsed.message
        : REMOVED_REASON_WORDS[parsed.reason];
    const saved = ownerId
      ? await notifyIn(ctx, {
          userId: ownerId,
          type: 'credit.removed',
          ...NOTICES.creditRemoved(cents, reasonWords),
          link: '/account/credit',
        })
      : null;
    return { outcome, saved, burst };
  });
  if (done.outcome.outcome === 'not-removable') {
    const state = outcomeText(done.outcome.state, 'used');
    const words =
      state === 'held'
        ? "This credit is on hold for an unpaid order, so it can't be removed."
        : state === 'expired'
          ? 'This credit has expired.'
          : state === 'removed'
            ? 'This credit was already removed.'
            : "This credit has been used, so it can't be removed.";
    throw new AppError('CREDIT_NOT_REMOVABLE', words, 409, { details: { state } });
  }
  if (done.outcome.outcome !== 'done') throw notFound('That credit');
  alertMoneyBurst(actor, done.burst);
  if (done.saved) await runSupportEffects([{ kind: 'saved-notice', saved: done.saved }]);
  return { couponId: parsed.couponId };
}

// ------------------------------------------------------------------ order help (A75)

/** A75.1, A75.2: "Can't cancel", or a reply that closes an order-help case. */
export async function answerOrderHelp(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = answerOrderHelpInput.parse(input);
  await staff({ support: ['read-case'], order: ['cancel'] });
  const clock = await storeClock(now);
  const message =
    parsed.answer === 'cant-cancel' && parsed.reason && parsed.reason !== 'other'
      ? CANT_CANCEL_WORDS[parsed.reason]
      : (parsed.text ?? '');
  const done = await runAs(actor, async (ctx) => {
    const outcome = await repo.answerOrderHelp(ctx, parsed.caseId, parsed.caseVersion, {
      answer: parsed.answer,
      reasonCode: parsed.reason ?? null,
      message,
      takeOver: parsed.takeOver,
      idleMinutes: SUPPORT_LIMITS.idleMinutes,
    });
    if (outcome.outcome !== 'decided') return { outcome, saved: null };
    await audit(ctx, {
      action: 'support.order-help-answered',
      targetType: 'support_case',
      targetId: parsed.caseId,
      data: { caseId: parsed.caseId, answer: parsed.answer, reason: parsed.reason ?? null },
    });
    const notice = await repo.findCaseNotice(ctx, parsed.caseId);
    const saved = notice?.customerId
      ? await notifyIn(ctx, {
          userId: notice.customerId,
          type: 'help.answered',
          ...NOTICES.answered(notice.order.number),
          link: `/orders/${notice.orderId}`,
          order: { orderId: notice.orderId, orderNumber: notice.order.number, status: 'help' },
        })
      : null;
    return {
      outcome: { ...outcome, version: await caseVersion(ctx, parsed.caseId), status: 'CLOSED' },
      saved,
    };
  });
  if (done.outcome.outcome !== 'decided') throw staffRefusal(done.outcome, clock);
  await announce(parsed.caseId, done.saved ? [{ kind: 'saved-notice', saved: done.saved }] : []);
  return result(done.outcome, parsed.caseId);
}

// ------------------------------------------------------------------ reports about couriers (A79)

/** A79: dismiss, or uphold with a warning, a suspension or nothing more. */
export async function decideCourierReport(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = decideCourierReportInput.parse(input);
  await staff(RESOLVE_REPORT);
  const clock = await storeClock(now);
  const row = await runAs(actor, (ctx) => repo.findCaseForDecision(ctx, parsed.caseId));
  if (!row || row.kind !== 'ABOUT_COURIER' || !row.report) throw notFound('That case');
  const facts = { orderNumber: row.order.number, customerName: row.order.user.name };
  for (const [field, text] of [
    ['warning', parsed.warning],
    ['suspend', parsed.suspend?.reason],
  ] as const) {
    const problem = text ? warningProblem(text, facts) : null;
    if (problem) {
      const message =
        problem === 'order-number' ? 'Take out the order number.' : "Take out the customer's name.";
      throw new AppError('INVALID_INPUT', message, 422, {
        fieldErrors: { [field]: [message] },
        details: { found: problem },
      });
    }
  }
  const banning = parsed.decision === 'uphold' && parsed.action === 'ban';
  const payload = {
    decision: parsed.decision,
    reasonCode: parsed.decision === 'dismiss' ? (parsed.dismissReason ?? null) : null,
    // F11: the decision is written upheld with no action, then the ban marks it banned (A92.1).
    action: parsed.decision === 'uphold' ? (banning ? 'none' : parsed.action) : null,
    warning: parsed.warning ?? null,
    delaySeconds: Math.round(supportTimings().warningDelayHours * 3600),
    staffNote: parsed.staffNote ?? null,
    stepUp: false,
    takeOver: parsed.takeOver,
    idleMinutes: SUPPORT_LIMITS.idleMinutes,
  };
  const box: { decided: repo.Outcome | null } = { decided: null };
  const record = async (ctx: DbContext, steppedUp: boolean, banId: string | null = null) => {
    const outcome = await repo.decideCourierReport(
      ctx,
      parsed.caseId,
      parsed.idempotencyKey,
      parsed.caseVersion,
      { ...payload, stepUp: steppedUp },
    );
    box.decided = outcome;
    if (outcome.outcome !== 'decided') {
      // Rolls back the suspension that shares this transaction.
      throw staffRefusal(outcome, clock);
    }
    await audit(ctx, {
      action: parsed.decision === 'uphold' ? 'support.report-upheld' : 'support.report-dismissed',
      targetType: 'support_case',
      targetId: parsed.caseId,
      data: {
        caseId: parsed.caseId,
        partnerId: row.report?.partnerId ?? null,
        action: banning ? 'banned' : payload.action,
        reason: payload.reasonCode,
        ...(banId && { banId }),
      },
    });
    if (parsed.action === 'warn') {
      await audit(ctx, {
        action: 'support.partner-warned',
        targetType: 'partner',
        targetId: row.report?.partnerId ?? '',
        data: { caseId: parsed.caseId, category: row.report?.category ?? null },
      });
    }
  };
  let banned: CaseActionResult['ban'];
  let banNotice: string | null = null;
  if (banning && parsed.ban) {
    // F11's ban with its preview check and effects; upheld and banned together, or neither.
    const started = await banUser(
      actor,
      {
        userId: row.report.partner.userId,
        expectedVersion: parsed.ban.accountVersion,
        idempotencyKey: parsed.idempotencyKey,
        previewToken: parsed.ban.previewToken,
        reason: parsed.ban.reason,
        staffNote: parsed.ban.staffNote,
        duration: parsed.ban.duration,
        orderChoices: parsed.ban.orderChoices,
        startAfterDelivery: parsed.ban.startAfterDelivery,
        seen: parsed.ban.seen,
        stepUp: parsed.stepUp,
      },
      { now, within: (ctx, banId) => record(ctx, false, banId), reportCaseId: parsed.caseId },
    );
    banned = {
      banId: started.banId,
      state: started.state,
      version: started.version,
      undoUntil: started.undoUntil,
    };
    // F11 3.3 (review P4): "Report upheld. Diego Alvarez is banned."
    banNotice = `Report upheld. ${started.noticeWords}`;
    if (started.replayed) box.decided = { outcome: 'replayed' };
  } else if (parsed.decision === 'uphold' && parsed.action === 'suspend' && parsed.suspend) {
    const partnerId = row.report.partnerId;
    // F6's suspension, its code step and its effects; the report's decision commits with it.
    await suspendPartner(
      actor,
      {
        partnerId,
        expectedVersion: parsed.suspend.partnerVersion,
        reason: parsed.suspend.reason,
        staffNote: parsed.staffNote,
        stepUp: parsed.stepUp,
      },
      (ctx) => record(ctx, true),
    );
  } else {
    await runAs(actor, (ctx) => record(ctx, false));
  }
  const outcome: repo.Outcome = box.decided ?? { outcome: 'not-found' };
  if (outcome.outcome === 'replayed') return result(outcome, parsed.caseId);
  const reporterId = typeof outcome.reporterId === 'string' ? outcome.reporterId : null;
  const warningId = typeof outcome.warningId === 'string' ? outcome.warningId : null;
  const effects: SupportEffect[] = [];
  if (reporterId) {
    effects.push({
      kind: 'notify',
      input: {
        userId: reporterId,
        type: 'help.report-reviewed',
        ...NOTICES.reviewed(),
        link: `/orders/${row.orderId}/help`,
        order: { orderId: row.orderId, orderNumber: row.order.number, status: 'help' },
      },
    });
  }
  if (warningId) {
    const visibleAt = new Date(
      now.getTime() + supportTimings().warningDelayHours * 3_600_000,
    ).toISOString();
    effects.push({ kind: 'warning', warningId, visibleAt });
  }
  await announce(parsed.caseId, effects);
  const latest = await runAs(actor, (ctx) => repo.findCaseOwner(ctx, parsed.caseId));
  return {
    caseId: parsed.caseId,
    version: latest?.version ?? 0,
    status: asStatus(latest?.status),
    replayed: false,
    boardNotice: banning
      ? (banNotice ?? 'Report upheld. The courier is banned.')
      : parsed.decision === 'uphold'
        ? 'Report upheld.'
        : 'Report dismissed.',
    ...(banned && { ban: banned }),
  };
}

// ------------------------------------------------------------------ couriers' reports (A80)

/** A80.2, A80.3: close with a message; ADMIN may add pay in the same transaction (one notice). */
export async function closeIncident(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CaseActionResult> {
  const parsed = closeIncidentInput.parse(input);
  await staff(RESOLVE_REPORT);
  const clock = await storeClock(now);
  const row = await runAs(actor, (ctx) => repo.findCaseForDecision(ctx, parsed.caseId));
  if (!row || row.kind !== 'FROM_COURIER' || !row.incident) throw notFound('That case');
  const courier = await runAs({ kind: 'system', reason: 'incident notice' }, async (ctx) => {
    const found = await repo.findCourierOf(ctx, row.orderId);
    return found?.courier ?? null;
  });
  // The words the dialog previewed, amount included, are what is saved and sent (A80.3).
  const askedPay = parsed.pay
    ? typeof parsed.pay.amount === 'number'
      ? parsed.pay.amount
      : parseAmountText(parsed.pay.amount)
    : null;
  const message = closeMessageWords({
    preset: parsed.preset,
    text: parsed.text,
    payCents: askedPay,
    courierName: courier?.user.name ?? null,
  });
  const box: { decided: repo.Outcome | null } = { decided: null };
  const record = async (ctx: DbContext, payEntryId: string | null, steppedUp: boolean) => {
    const outcome = await repo.closeIncident(
      ctx,
      parsed.caseId,
      parsed.idempotencyKey,
      parsed.caseVersion,
      {
        message,
        reasonCode: parsed.preset ?? null,
        staffNote: parsed.staffNote ?? null,
        payEntryId,
        stepUp: steppedUp,
        takeOver: parsed.takeOver,
        idleMinutes: SUPPORT_LIMITS.idleMinutes,
      },
    );
    box.decided = outcome;
    if (outcome.outcome !== 'decided' && outcome.outcome !== 'replayed')
      throw staffRefusal(outcome, clock);
    if (outcome.outcome === 'decided') {
      await audit(ctx, {
        action: 'support.incident-closed',
        targetType: 'support_case',
        targetId: parsed.caseId,
        data: { caseId: parsed.caseId, pay: payEntryId !== null },
      });
    }
  };
  let payCents: number | null = null;
  if (parsed.pay) {
    // F9's adjustment, with its role, cap, version and code step; the close commits with it.
    const adjusted = await adjustEarnings(
      actor,
      {
        partnerId: row.incident.partnerId,
        expectedVersion: parsed.pay.expectedLedgerVersion,
        idempotencyKey: parsed.pay.idempotencyKey,
        direction: 'add',
        amount: parsed.pay.amount,
        reason: parsed.pay.reason,
        message: message.slice(0, 200) || 'Pay added by Foodz support.',
        orderNumber: row.order.number,
        note: parsed.staffNote,
        stepUp: parsed.stepUp,
      },
      now,
      (ctx, entryId) => record(ctx, entryId, true),
    );
    payCents = adjusted.amountCents;
  } else {
    await runAs(actor, (ctx) => record(ctx, null, false));
  }
  const outcome: repo.Outcome = box.decided ?? { outcome: 'not-found' };
  if (outcome.outcome === 'decided') {
    const userId = courier?.userId ?? null;
    const notice = NOTICES.reportClosed(row.order.number, message);
    await announce(
      parsed.caseId,
      userId
        ? [
            {
              kind: 'notify',
              input: {
                userId,
                type: 'support.report-closed',
                ...notice,
                link: '/partner/profile/reports',
                partner: { type: 'support.report-closed' },
              },
            },
          ]
        : [],
    );
  }
  const latest = await runAs(actor, (ctx) => repo.findCaseOwner(ctx, parsed.caseId));
  return {
    caseId: parsed.caseId,
    version: latest?.version ?? 0,
    status: asStatus(latest?.status),
    replayed: outcome.outcome === 'replayed',
    boardNotice: payCents ? `Closed, with ${formatPrice(payCents)} added.` : 'Report closed.',
  };
}

// ------------------------------------------------------------------ from the order page (A76, A77.2)

/** A76: a refund staff make from a delivered order's page, recorded as a case already decided. */
export async function refundFromOrder(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<RefundDecisionResult> {
  const parsed = refundFromOrderInput.parse(input);
  const viewer = await staff({ support: ['decide-refund'], order: ['refund'] });
  const clock = await storeClock(now);
  const timings = supportTimings();
  const loaded = await runAs(actor, async (ctx) => ({
    order: await repo.findOrderForHelp(ctx, parsed.orderId),
    store: await repo.findStore(ctx),
  }));
  const order = loaded.order;
  if (!order) throw notFound('That order');
  const taxRateBps = order.taxRateBps ?? loaded.store?.taxRateBps ?? 700;
  const eligible = order.items
    .filter((item) => item.promoEligible)
    .reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
  const lines = parsed.lines.map((line) => {
    const item = order.items.find((candidate) => candidate.id === line.orderItemId);
    if (!item || line.count > item.quantity) {
      throw invalidInput('Choose dishes from this order.', {
        lines: ['Choose dishes from this order.'],
      });
    }
    const figure = dishFigure({
      unitPriceCents: item.unitPriceCents,
      count: line.count,
      promoEligible: item.promoEligible,
      eligibleCents: eligible,
      discountCents: order.discountCents,
      taxRateBps,
    });
    const approved = choiceCents(line.choice, figure, line.otherCents);
    if (approved === null) {
      throw invalidInput('Enter an amount up to the figure.', {
        lines: ['Enter an amount up to the figure.'],
      });
    }
    return {
      kind: 'dish',
      orderItemId: item.id,
      count: line.count,
      problem: line.problem,
      figureCents: figure,
      choice: line.choice,
      approvedCents: approved,
    };
  });
  const added = parsed.added.map((line) => {
    const cap =
      line.kind === 'delivery-fee'
        ? lateFigure(order)
        : line.kind === 'tip'
          ? order.tipCents
          : null;
    if (cap === null || line.cents > cap) {
      throw invalidInput('That line is more than it cost.', {
        added: ['That line is more than it cost.'],
      });
    }
    return {
      kind: line.kind,
      orderItemId: null,
      choice: null,
      figureCents: cap,
      approvedCents: line.cents,
      addedReason: line.reason,
    };
  });
  const totalCents = [...lines, ...added].reduce((sum, line) => sum + line.approvedCents, 0);
  if (totalCents === 0) {
    throw invalidInput('Approve at least one line.', { lines: ['Approve at least one line.'] });
  }
  if (viewer.role === 'support' && totalCents > SUPPORT_LIMITS.supportCapCents) {
    throw new AppError('LIMIT_SUPPORT_REFUND', 'Approvals over $100.00 need an admin.', 403, {
      details: { capCents: SUPPORT_LIMITS.supportCapCents, totalCents },
    });
  }
  const money = await liveMoney(order);
  const cardLike = money.route === 'card' || money.route === 'sample';
  const route =
    parsed.creditInstead || !cardLike
      ? cardLike
        ? 'credit-instead'
        : 'credit'
      : money.route === 'sample'
        ? 'sample'
        : 'card';
  const steppedUp = await ensureStepUp(actor, parsed.stepUp, now);
  const full = lines.every((line) => line.approvedCents === line.figureCents);
  const preset = parsed.message?.preset ? PRESET_WORDS[parsed.message.preset] : null;
  const message = [preset, parsed.message?.text].filter(Boolean).join(' ') || null;
  const done = await withFreshCode((code) =>
    runAs(actor, async (ctx) => {
      const burst = await moneyStop(ctx, actor, now);
      const ends = await repo.creditEndsAt(ctx, timings.creditMonths);
      const outcome = await repo.createStaffRefund(
        ctx,
        order.id,
        parsed.idempotencyKey,
        {
          reasons: [...new Set(parsed.lines.map((line) => line.problem))],
          askedCents: lines.reduce((sum, line) => sum + line.figureCents, 0),
          paidWith: money.route === 'credit' ? 'cash' : money.route,
          route: money.route,
          lines: lines.map((line) => ({
            kind: line.kind,
            orderItemId: line.orderItemId,
            count: line.count,
            problem: line.problem,
            figureCents: line.figureCents,
          })),
        },
        {
          outcome: full ? 'approved' : 'part-approved',
          status: full ? 'APPROVED' : 'PART_APPROVED',
          total: totalCents,
          route,
          message,
          staffNote: parsed.staffNote,
          stepUp: steppedUp,
          paidCents: money.paidCents,
          externalCents: money.externalCents,
          refundKey: `refund-${order.id}-phone-${parsed.idempotencyKey}`,
          credit: { code, endsAt: ends.toISOString() },
          lines: [
            ...lines.map((line) => ({
              kind: line.kind,
              orderItemId: line.orderItemId,
              choice: line.choice,
              figureCents: line.figureCents,
              approvedCents: line.approvedCents,
              addedReason: null,
            })),
            ...added,
          ],
        },
      );
      if (outcome.outcome !== 'decided') return { outcome, saved: null, ends, burst };
      const caseId = repo.outcomeText(outcome.caseId);
      await audit(ctx, {
        action: 'support.refund-approved',
        targetType: 'support_case',
        targetId: caseId,
        data: {
          caseId,
          orderId: order.id,
          cents: totalCents,
          route,
          from: 'order',
          stepUp: steppedUp,
        },
      });
      const saved = await notifyIn(ctx, {
        userId: order.userId,
        type: 'help.decided',
        ...NOTICES.decided(order.number, full ? 'approvedCard' : 'partlyApproved'),
        link: `/orders/${order.id}/help`,
        order: { orderId: order.id, orderNumber: order.number, status: 'help' },
      });
      return { outcome, saved, ends, burst };
    }),
  );
  const outcome = done.outcome;
  if (outcome.outcome === 'decided') alertMoneyBurst(actor, done.burst);
  if (outcome.outcome !== 'decided' && outcome.outcome !== 'replayed')
    throw staffRefusal(outcome, clock);
  const caseId = repo.outcomeText(outcome.caseId);
  if (outcome.outcome === 'decided') {
    const refundPaymentId = repo.outcomeText(outcome.refundPaymentId);
    await announce(caseId, [
      ...(done.saved ? [{ kind: 'saved-notice' as const, saved: done.saved }] : []),
      ...(refundPaymentId && route === 'card'
        ? [{ kind: 'refund' as const, refundPaymentId, orderId: order.id }]
        : []),
      ...(order.user.isDemo
        ? []
        : [{ kind: 'email' as const, caseId, email: 'decided' as const, change: 'decided' }]),
    ]);
  }
  return {
    caseId,
    status: full ? 'APPROVED' : 'PART_APPROVED',
    totalCents,
    route,
    credit:
      route === 'credit' || route === 'credit-instead'
        ? { cents: totalCents, expiresOn: expiresOnWords(done.ends, clock.timeZone) }
        : null,
    refund:
      route === 'card' ? { state: 'pending' } : route === 'sample' ? { state: 'sample' } : null,
    version: Number(outcome.version ?? 0),
    replayed: outcome.outcome === 'replayed',
    boardNotice: boardNoticeOf(route, totalCents, order.user.name, cardWordsOf(order)),
  };
}

/** A77.2: retry an automatic refund (F4, F5) that gave up, with a new key. */
export async function retryAutoRefund(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<{ orderId: string; refundPaymentId: string }> {
  const parsed = retryAutoRefundInput.parse(input);
  await staff({ order: ['refund'] });
  const order = await runAs(actor, (ctx) => repo.findOrderForHelp(ctx, parsed.orderId));
  if (!order?.stripePaymentIntentId) throw notFound('That order');
  const gateway = paymentGateway();
  if (!gateway) throw unavailable();
  let remaining = 0;
  try {
    const intent = await gateway.retrieveIntent(order.stripePaymentIntentId);
    remaining = Math.max(0, intent.amountReceivedCents - intent.refundedCents);
  } catch {
    throw unavailable();
  }
  const steppedUp = await ensureStepUp(actor, parsed.stepUp, now);
  let autoBurst: number | null = null;
  const outcome = await runAs(actor, async (ctx) => {
    const burst = await moneyStop(ctx, actor, now);
    const out = await repo.retryAutoRefund(ctx, order.id, parsed.orderVersion, remaining);
    if (out.outcome === 'done') {
      autoBurst = burst;
      await audit(ctx, {
        action: 'support.refund-retried',
        targetType: 'order',
        targetId: order.id,
        data: { orderId: order.id, cents: remaining, auto: true, stepUp: steppedUp },
      });
    }
    return out;
  });
  if (outcome.outcome === 'changed') {
    throw new AppError('ORDER_CHANGED', 'This order changed a moment ago. Check it again.', 409, {
      details: { orderId: order.id },
    });
  }
  if (outcome.outcome !== 'done') {
    throw new AppError('HELP_NOT_OFFERED', "There's no refund to retry on this order.", 409, {
      details: { why: 'no-refund' },
    });
  }
  if (autoBurst !== null) alertMoneyBurst(actor, autoBurst);
  const refundPaymentId = repo.outcomeText(outcome.refundPaymentId);
  await runSupportEffects([{ kind: 'refund', refundPaymentId, orderId: order.id }]);
  return { orderId: order.id, refundPaymentId };
}
