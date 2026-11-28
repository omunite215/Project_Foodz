import 'server-only';
import { formatPrice } from '@/lib/format';
import { isStaff } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs, runAsSystem } from '@/server/db/context';
import { AppError, invalidInput, notFound } from '@/server/errors';
import { cardLabel } from '@/server/modules/orders/text';
import { formatWait, takeAttempt } from '@/server/security/rate-limit';
import { presignDownload } from '@/server/storage/s3';
import { firstNameOf } from '@/server/modules/delivery/text';
import { newClock, type StoreClock, storeClock } from './clock';
import { type SupportEffect, runSupportEffects } from './effects';
import * as repo from './repo';
import { outcomeText } from './repo';
import {
  cardState,
  dishFigure,
  helpOffers,
  lateFigure,
  type MoneyRoute,
  paidCentsOf,
  promisedEndOf,
  refundableNow,
  routeOf,
  supportTimings,
} from './rules';
import {
  askToCancelInput,
  type CourierReportCard,
  helpMessageInput,
  type HelpQuote,
  helpQuoteInput,
  type MyCredits,
  type OrderHelpCard,
  type OrderHelpView,
  type OrderSummaryHelp,
  type PhotoLink,
  type ReportCategory,
  reportCourierInput,
  type RequestCardDTO,
  requestHelpInput,
  sayLateInput,
  SUPPORT_FIELD_ERRORS,
  withdrawHelpInput,
  type DishProblem,
  CASE_STATUSES,
  type CaseStatus,
} from './schema';
import {
  CATEGORY_WORDS,
  DISPUTE_WORDS,
  KITCHEN_CLOSED_WORDS,
  LATE_LINE,
  NEVER_ARRIVED_LINE,
  NEVER_ARRIVED_SMALL_WORDS,
  QUOTE_SMALL_WORDS,
  REJECT_WORDS,
  REMOVED_REASON_WORDS,
  REPORT_REVIEWED_WORDS,
  REPORT_SENT_WORDS,
  changedWords,
  customerChangedWords,
  dishLineWords,
  expiresOnWords,
  lateWords,
  onTimeWords,
  orderHelpWords,
  quoteTotalWords,
  quoteWhereWords,
  requestCardWords,
  whereWords,
  windowWords,
} from './text';

/*
 * The customer's side of F10 (contract §4): the help view on the order page, the figures she
 * could get back, filing a request, a courier report or an order-help ping, her messages and
 * withdrawal, and her store credit. Staff accounts are refused; another customer's ids answer
 * "not found". Every figure is worked here from the order's own rows.
 */

const PHOTO_LINK_SECONDS = 300;

const notACustomer = () =>
  new AppError('NOT_A_CUSTOMER', "Staff accounts can't ask for help with orders.", 403);
const orderNotFound = () => new AppError('NOT_FOUND', 'Order not found.', 404);

function requireCustomer(actor: UserActor) {
  if (isStaff(actor.role)) throw notACustomer();
}

const isProblem = (value: string): value is DishProblem =>
  ['missing', 'wrong', 'damaged', 'cold', 'other'].includes(value);
const asStatus = (value: string): CaseStatus =>
  CASE_STATUSES.find((status) => status === value) ?? 'SENT';
const ROUTES = ['card', 'credit', 'sample', 'demo'] as const;
const asRoute = (value: string | undefined): MoneyRoute | undefined =>
  ROUTES.find((route) => route === value);
const REQUEST_KINDS = ['food', 'late', 'never-arrived', 'phone'] as const;
const asRequestKind = (value: string | undefined): RequestCardDTO['kind'] =>
  REQUEST_KINDS.find((kind) => kind === value) ?? 'food';
const wordOf = (map: Readonly<Record<string, string>>, key: string | null): string | undefined =>
  key !== null && Object.hasOwn(map, key) ? map[key] : undefined;

// ------------------------------------------------------------------ figures

interface Figures {
  route: MoneyRoute;
  paidWith: 'cash' | 'card' | 'sample' | 'demo';
  cardWords: string | null;
  refundableCents: number;
  taxRateBps: number;
  eligibleCents: number;
}

async function figuresOf(
  ctx: DbContext,
  order: repo.HelpOrderRow,
  storeTaxBps: number,
): Promise<Figures> {
  const route = routeOf({
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    status: order.status,
    totalCents: order.totalCents,
    hasPaymentIntent: order.stripePaymentIntentId !== null,
    demo: order.user.isDemo,
  });
  const ours = await repo.oursRefundedCents(ctx, order.id);
  const succeeded = await repo.succeededRefundedCents(ctx, order.id);
  // The customer's ceiling comes from the order's own figures; staff read Stripe before deciding.
  const paid = paidCentsOf(
    {
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      status: order.status,
      totalCents: order.totalCents,
      hasPaymentIntent: order.stripePaymentIntentId !== null,
      demo: order.user.isDemo,
    },
    order.totalCents,
  );
  return {
    route,
    paidWith: route === 'credit' ? 'cash' : route,
    cardWords:
      order.cardBrand && order.cardLast4 ? cardLabel(order.cardBrand, order.cardLast4) : null,
    refundableCents: refundableNow({
      paidCents: paid,
      externalRefundedCents: Math.max(0, order.refundedCents - succeeded),
      oursCents: ours,
      creditedCents: order.creditedCents,
    }),
    taxRateBps: order.taxRateBps ?? storeTaxBps,
    eligibleCents: order.items
      .filter((item) => item.promoEligible)
      .reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0),
  };
}

interface QuotedLine {
  kind: 'dish' | 'delivery-fee' | 'whole-order';
  orderItemId: string | null;
  count: number;
  problem: string;
  gotInstead: string | null;
  figureCents: number;
  words: string;
}

type ParsedQuote = ReturnType<typeof helpQuoteInput.parse>;

function quoteLines(order: repo.HelpOrderRow, figures: Figures, input: ParsedQuote): QuotedLine[] {
  if (input.kind === 'late') {
    return [
      {
        kind: 'delivery-fee',
        orderItemId: null,
        count: 1,
        problem: 'late',
        gotInstead: null,
        figureCents: Math.min(lateFigure(order), figures.refundableCents),
        words: LATE_LINE,
      },
    ];
  }
  if (input.kind === 'never-arrived') {
    const owed =
      figures.route === 'credit' && input.paidCourier === false ? 0 : figures.refundableCents;
    return [
      {
        kind: 'whole-order',
        orderItemId: null,
        count: 1,
        problem: 'never-arrived',
        gotInstead: null,
        figureCents: owed,
        words: NEVER_ARRIVED_LINE,
      },
    ];
  }
  return input.dishes.map((line) => {
    const item = order.items.find((candidate) => candidate.id === line.orderItemId);
    if (!item || line.count > item.quantity) {
      throw invalidInput('Check the dishes.', { dishes: ['Choose dishes from this order.'] });
    }
    return {
      kind: 'dish' as const,
      orderItemId: item.id,
      count: line.count,
      problem: line.problem,
      gotInstead: line.gotInstead ?? null,
      figureCents: dishFigure({
        unitPriceCents: item.unitPriceCents,
        count: line.count,
        promoEligible: item.promoEligible,
        eligibleCents: figures.eligibleCents,
        discountCents: order.discountCents,
        taxRateBps: figures.taxRateBps,
      }),
      words: dishLineWords(item.title, line.problem, line.count, item.quantity),
    };
  });
}

function quoteOf(lines: QuotedLine[], figures: Figures, input: ParsedQuote): HelpQuote {
  const asked = lines.reduce((sum, line) => sum + line.figureCents, 0);
  const totalCents = Math.min(asked, figures.refundableCents);
  const paidCourier = input.kind === 'never-arrived' ? input.paidCourier : undefined;
  return {
    // 1.9: the label without the figure, which sits beside it.
    lines: lines.map((line) => ({
      orderItemId: line.orderItemId,
      words: line.words,
      cents: line.figureCents,
    })),
    totalCents,
    totalWords: quoteTotalWords(
      input.kind,
      totalCents,
      figures.route,
      figures.cardWords,
      paidCourier,
    ),
    whereWords: quoteWhereWords(input.kind, figures.route, figures.cardWords),
    smallWords:
      input.kind === 'never-arrived' && !(figures.route === 'credit' && paidCourier === false)
        ? NEVER_ARRIVED_SMALL_WORDS
        : QUOTE_SMALL_WORDS,
  };
}

async function loadOwnOrder(ctx: DbContext, actor: UserActor, orderId: string) {
  const order = await repo.findOrderForHelp(ctx, orderId);
  if (!order || order.userId !== actor.userId) throw orderNotFound();
  return order;
}

/** S2.5: what she could get back, worked out on the server, nothing saved. */
export async function quoteHelp(actor: UserActor, input: unknown): Promise<HelpQuote> {
  requireCustomer(actor);
  const parsed = helpQuoteInput.parse(input);
  return runAs(actor, async (ctx) => {
    const store = await repo.findStore(ctx);
    const order = await loadOwnOrder(ctx, actor, parsed.orderId);
    const figures = await figuresOf(ctx, order, store?.taxRateBps ?? 700);
    return quoteOf(quoteLines(order, figures, parsed), figures, parsed);
  });
}

// ------------------------------------------------------------------ limits

async function takeFilingLimit(actor: UserActor, clock: StoreClock) {
  try {
    await takeAttempt('help.request', `user:${actor.userId}`);
  } catch (error) {
    if (error instanceof AppError && error.code === 'RATE_LIMITED') {
      const wait = formatWait(error.retryAfterSeconds ?? 60);
      throw new AppError(
        'RATE_LIMITED',
        `You've sent a lot of requests today. Try again in ${wait}, or call us on ${clock.phoneDisplay}.`,
        429,
        { retryAfterSeconds: error.retryAfterSeconds },
      );
    }
    throw error;
  }
}

async function takeMessageLimit(actor: UserActor, clock: StoreClock) {
  try {
    await takeAttempt('help.message', `user:${actor.userId}`);
  } catch (error) {
    if (error instanceof AppError && error.code === 'RATE_LIMITED') {
      const wait = formatWait(error.retryAfterSeconds ?? 60);
      throw new AppError(
        'RATE_LIMITED',
        `You've sent a lot of messages. Try again in ${wait}, or call us on ${clock.phoneDisplay}.`,
        429,
        { retryAfterSeconds: error.retryAfterSeconds },
      );
    }
    throw error;
  }
}

// ------------------------------------------------------------------ outcomes

const badUploads = () =>
  invalidInput('Check the photos.', {
    uploadIds: ['These photos can no longer be attached. Add them again.'],
  });

/** A function call that may raise "bad-uploads" from the photo checks. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Error && error.message.includes('bad-uploads')) throw badUploads();
    throw error;
  }
}

function refusal(outcome: repo.Outcome, clock: StoreClock, kind: 'refund' | 'courier'): AppError {
  switch (outcome.outcome) {
    case 'not-found':
      return orderNotFound();
    case 'window-closed': {
      const closedAt =
        typeof outcome.closedAt === 'string' ? new Date(`${outcome.closedAt}Z`) : clock.now;
      const words =
        kind === 'refund'
          ? (windowWords(closedAt, closedAt, clock.now, clock.timeZone, clock.phoneDisplay)
              .closedWords ?? 'Refund requests for this order have closed.')
          : 'Reports about this courier closed 7 days after delivery.';
      return new AppError('HELP_WINDOW_CLOSED', words, 409, {
        details: { kind, closedAt: closedAt.toISOString(), words },
      });
    }
    case 'disputed':
      return new AppError('ORDER_DISPUTED', DISPUTE_WORDS, 409, {
        details: { words: DISPUTE_WORDS },
      });
    case 'exists':
      return new AppError(
        'HELP_ALREADY_REQUESTED',
        kind === 'refund'
          ? 'You already sent a request about this order.'
          : 'You already reported this courier.',
        409,
        { details: { caseId: outcomeText(outcome.caseId, '') } },
      );
    case 'not-offered':
      return new AppError(
        'HELP_NOT_OFFERED',
        "This isn't available for this order right now.",
        409,
        {
          details: { why: outcomeText(outcome.why, '') },
        },
      );
    case 'bad-lines':
      return invalidInput('Check the dishes.', { dishes: ['Choose dishes from this order.'] });
    case 'not-allowed':
      return outcome.why === 'demo'
        ? invalidInput(SUPPORT_FIELD_ERRORS.demo, { note: [SUPPORT_FIELD_ERRORS.demo] })
        : notACustomer();
    default:
      return new AppError('CONFLICT', 'Something changed. Please try again.', 409);
  }
}

const caseIdOf = (outcome: repo.Outcome) =>
  typeof outcome.caseId === 'string' ? outcome.caseId : null;

// ------------------------------------------------------------------ filing (S2, S6, S7)

/** S2: a refund request. A repeat with the same form key answers the first request (S2.8). */
export async function requestHelp(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<RequestCardDTO> {
  requireCustomer(actor);
  const parsed = requestHelpInput.parse(input);
  const clock = await storeClock(now);
  const timings = supportTimings();
  if (actor.isDemo && (parsed.note || ('uploadIds' in parsed && parsed.uploadIds.length > 0))) {
    throw invalidInput(SUPPORT_FIELD_ERRORS.demo, { note: [SUPPORT_FIELD_ERRORS.demo] });
  }
  await takeFilingLimit(actor, clock);
  const store = await runAs(actor, (ctx) => repo.findStore(ctx));
  const outcome = await guarded(() =>
    runAs(actor, async (ctx) => {
      const order = await loadOwnOrder(ctx, actor, parsed.orderId);
      const figures = await figuresOf(ctx, order, store?.taxRateBps ?? 700);
      if (parsed.kind === 'food') {
        const other = parsed.dishes.find((line) => line.problem === 'other');
        if (other && !parsed.note) {
          const title =
            order.items.find((item) => item.id === other.orderItemId)?.title ?? 'this dish';
          const message = SUPPORT_FIELD_ERRORS.otherNote(title);
          throw invalidInput(message, { note: [message] });
        }
      }
      if (
        parsed.kind === 'never-arrived' &&
        figures.route === 'credit' &&
        parsed.paidCourier === undefined
      ) {
        throw invalidInput('Tell us whether you paid the courier.', {
          paidCourier: ['Choose yes or no.'],
        });
      }
      const lines = quoteLines(order, figures, parsed);
      const asked = Math.min(
        lines.reduce((sum, line) => sum + line.figureCents, 0),
        figures.refundableCents,
      );
      const minutesSinceDelivery = order.deliveredAt
        ? Math.floor((now.getTime() - order.deliveredAt.getTime()) / 60_000)
        : null;
      const due = newClock(
        { kind: 'REFUND', requestKind: parsed.kind, minutesSinceDelivery },
        clock,
      );
      const reasons =
        parsed.kind === 'food'
          ? [...new Set(parsed.dishes.map((line) => line.problem))]
          : [parsed.kind];
      const result = await repo.fileRefundRequest(ctx, {
        orderId: order.id,
        key: parsed.idempotencyKey,
        windowSeconds: timings.helpWindowHours * 3600,
        uploadIds: 'uploadIds' in parsed ? parsed.uploadIds : [],
        payload: {
          kind: parsed.kind,
          note: parsed.note ?? null,
          paidCourier: parsed.kind === 'never-arrived' ? (parsed.paidCourier ?? null) : null,
          route: figures.route,
          paidWith: figures.paidWith,
          askedCents: asked,
          urgent: due.urgent,
          dueMinutes: due.minutes,
          amberMinutes: due.amberMinutes,
          dueAt: due.dueAt.toISOString(),
          reasons,
          lines: lines.map((line) => ({
            kind: line.kind,
            orderItemId: line.orderItemId,
            count: line.count,
            problem: line.problem,
            gotInstead: line.gotInstead,
            figureCents: line.figureCents,
          })),
        },
      });
      return { result, urgent: due.urgent, pool: order.user.isDemo ? 'DEMO' : 'REAL' };
    }),
  );
  const caseId = caseIdOf(outcome.result);
  if (!caseId || !['filed', 'replayed'].includes(outcome.result.outcome)) {
    throw refusal(outcome.result, clock, 'refund');
  }
  if (outcome.result.outcome === 'filed') {
    await runSupportEffects(
      filedEffects(caseId, 'REFUND', outcome.urgent, outcome.pool, parsed.orderId, true),
    );
  }
  const view = await getOrderHelpView(actor, parsed.orderId, now);
  if (!view?.request) throw orderNotFound();
  return view.request;
}

function filedEffects(
  caseId: string,
  kind: 'REFUND' | 'ORDER_HELP' | 'ABOUT_COURIER',
  urgent: boolean,
  pool: string,
  orderId: string,
  email: boolean,
): SupportEffect[] {
  return [
    {
      kind: 'announce',
      ping: { caseId, kind, urgent, pool, orderId, customerVisible: kind !== 'ABOUT_COURIER' },
    },
    { kind: 'filed', caseId, caseKind: kind, urgent, pool },
    ...(email && pool === 'REAL'
      ? [{ kind: 'email' as const, caseId, email: 'received' as const, change: 'filed' }]
      : []),
  ];
}

/** S6: a report about the courier, from pickup to 7 days after delivery, one per order. */
export async function reportCourier(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CourierReportCard> {
  requireCustomer(actor);
  const parsed = reportCourierInput.parse(input);
  const clock = await storeClock(now);
  if (actor.isDemo && parsed.uploadIds.length > 0) {
    throw invalidInput(SUPPORT_FIELD_ERRORS.demo, { uploadIds: [SUPPORT_FIELD_ERRORS.demo] });
  }
  const due = newClock({ kind: 'ABOUT_COURIER', category: parsed.category }, clock);
  const result = await guarded(() =>
    runAs(actor, (ctx) =>
      repo.fileCourierReport(ctx, {
        orderId: parsed.orderId,
        key: parsed.idempotencyKey,
        category: parsed.category,
        description: parsed.description,
        uploadIds: parsed.uploadIds,
        windowDays: supportTimings().courierWindowDays,
        payload: {
          paidWith: 'card',
          urgent: due.urgent,
          dueMinutes: due.minutes,
          amberMinutes: due.amberMinutes,
          dueAt: due.dueAt.toISOString(),
          reasons: [parsed.category],
        },
      }),
    ),
  );
  const caseId = caseIdOf(result);
  if (result.outcome === 'exists' && caseId) {
    const view = await getOrderHelpView(actor, parsed.orderId, now);
    if (view?.courierReport) return view.courierReport;
  }
  if (!caseId || !['filed', 'replayed'].includes(result.outcome))
    throw refusal(result, clock, 'courier');
  if (result.outcome === 'filed') {
    await runSupportEffects(
      filedEffects(
        caseId,
        'ABOUT_COURIER',
        false,
        actor.isDemo ? 'DEMO' : 'REAL',
        parsed.orderId,
        false,
      ),
    );
  }
  const view = await getOrderHelpView(actor, parsed.orderId, now);
  if (!view?.courierReport) throw orderNotFound();
  return view.courierReport;
}

async function fileOrderHelp(
  actor: UserActor,
  orderId: string,
  key: string,
  kind: 'cancel' | 'late',
  reason: string | null,
  note: string | null,
  now: Date,
): Promise<OrderHelpCard> {
  requireCustomer(actor);
  const clock = await storeClock(now);
  if (actor.isDemo && note)
    throw invalidInput(SUPPORT_FIELD_ERRORS.demo, { note: [SUPPORT_FIELD_ERRORS.demo] });
  await takeFilingLimit(actor, clock);
  const due = newClock({ kind: 'ORDER_HELP' }, clock);
  const result = await runAs(actor, (ctx) =>
    repo.fileOrderHelp(ctx, {
      orderId,
      key,
      kind,
      reason,
      note,
      payload: {
        paidWith: 'card',
        urgent: true,
        dueMinutes: due.minutes,
        amberMinutes: due.amberMinutes,
        dueAt: due.dueAt.toISOString(),
        reasons: [kind],
      },
    }),
  );
  const caseId = caseIdOf(result);
  if (!caseId || !['filed', 'replayed', 'exists'].includes(result.outcome))
    throw refusal(result, clock, 'refund');
  if (result.outcome === 'filed') {
    await runSupportEffects(
      filedEffects(caseId, 'ORDER_HELP', true, actor.isDemo ? 'DEMO' : 'REAL', orderId, false),
    );
  }
  const view = await getOrderHelpView(actor, orderId, now);
  const card = view?.orderHelp.find((candidate) => candidate.caseId === caseId);
  if (!card) throw orderNotFound();
  return card;
}

/** S7.2: ask to cancel once the kitchen has started. */
export async function askToCancel(actor: UserActor, input: unknown, now = new Date()) {
  const parsed = askToCancelInput.parse(input);
  return fileOrderHelp(
    actor,
    parsed.orderId,
    parsed.idempotencyKey,
    'cancel',
    parsed.reason,
    parsed.note ?? null,
    now,
  );
}

/** S7.4: "My order is late" while it's coming. It doesn't use up the refund request. */
export async function sayLate(actor: UserActor, input: unknown, now = new Date()) {
  const parsed = sayLateInput.parse(input);
  return fileOrderHelp(
    actor,
    parsed.orderId,
    parsed.idempotencyKey,
    'late',
    null,
    parsed.note ?? null,
    now,
  );
}

// ------------------------------------------------------------------ messages and withdrawal (S3)

/** S3.4, S3.5: a message or photo; on staff's question it's the reply, with a fresh clock. */
export async function addHelpMessage(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<RequestCardDTO> {
  requireCustomer(actor);
  const parsed = helpMessageInput.parse(input);
  const clock = await storeClock(now);
  if (actor.isDemo)
    throw invalidInput(SUPPORT_FIELD_ERRORS.demo, { text: [SUPPORT_FIELD_ERRORS.demo] });
  await takeMessageLimit(actor, clock);
  const due = newClock({ kind: 'REFUND', requestKind: 'food', minutesSinceDelivery: null }, clock);
  const done = await guarded(() =>
    runAs(actor, async (ctx) => {
      const owned = await repo.findCaseOwner(ctx, parsed.caseId);
      if (!owned || owned.customerId !== actor.userId) throw notFound('That request');
      const result = await repo.addCaseMessage(ctx, {
        caseId: parsed.caseId,
        key: parsed.idempotencyKey,
        body: parsed.text ?? null,
        uploadIds: parsed.uploadIds,
        dueAt: due.dueAt,
      });
      return { result, owned };
    }),
  );
  const { result, owned } = done;
  if (result.outcome === 'changed') {
    throw caseChanged(result, clock, 'customer');
  }
  if (!['filed', 'replayed'].includes(result.outcome)) throw refusal(result, clock, 'refund');
  if (result.outcome === 'filed') {
    await runSupportEffects([
      {
        kind: 'announce',
        ping: {
          caseId: owned.id,
          kind: owned.kind,
          urgent: false,
          pool: owned.pool,
          orderId: owned.orderId,
        },
      },
    ]);
  }
  const view = await getOrderHelpView(actor, owned.orderId, now);
  if (!view?.request) throw notFound('That request');
  return view.request;
}

/**
 * A stale-version refusal. Staff read who acted ("Morgan Diaz took this case…"); a customer only
 * ever reads Foodz support's words, and the name is never read for her (frontend gate S1).
 */
export function caseChanged(
  outcome: repo.Outcome,
  clock: StoreClock,
  audience: 'staff' | 'customer',
): AppError {
  const raw = typeof outcome.latest === 'object' && outcome.latest !== null ? outcome.latest : null;
  const type = raw ? String(Reflect.get(raw, 'type') ?? '') : '';
  const at = raw ? `${String(Reflect.get(raw, 'at') ?? '')}Z` : '';
  let words: string;
  if (audience === 'customer') {
    words = customerChangedWords(raw ? { type, at } : null, clock.timeZone);
  } else {
    const name = raw ? Reflect.get(raw, 'actorName') : null;
    words = changedWords(
      raw
        ? {
            type,
            actorKind: String(Reflect.get(raw, 'actorKind') ?? ''),
            actorName: typeof name === 'string' ? name : null,
            at,
          }
        : null,
      null,
      clock.timeZone,
    );
  }
  const status = outcomeText(outcome.status, '');
  return new AppError('CASE_CHANGED', words, 409, {
    details: {
      caseId: outcomeText(outcome.caseId, ''),
      version: Number(outcome.version ?? 0),
      status,
      words,
      closeOnly: !['SENT', 'IN_REVIEW', 'NEEDS_INFO'].includes(status),
    },
  });
}

/** S3.6: withdraw before a decision. */
export async function withdrawHelp(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<RequestCardDTO | OrderHelpCard> {
  requireCustomer(actor);
  const parsed = withdrawHelpInput.parse(input);
  const clock = await storeClock(now);
  await takeMessageLimit(actor, clock);
  const done = await runAs(actor, async (ctx) => {
    const owned = await repo.findCaseOwner(ctx, parsed.caseId);
    if (!owned || owned.customerId !== actor.userId) throw notFound('That request');
    return { owned, result: await repo.withdrawCase(ctx, parsed.caseId, parsed.expectedVersion) };
  });
  if (done.result.outcome === 'changed') throw caseChanged(done.result, clock, 'customer');
  if (done.result.outcome !== 'done') throw notFound('That request');
  await runSupportEffects([
    {
      kind: 'announce',
      ping: {
        caseId: done.owned.id,
        kind: done.owned.kind,
        urgent: false,
        pool: done.owned.pool,
        orderId: done.owned.orderId,
      },
    },
  ]);
  const view = await getOrderHelpView(actor, done.owned.orderId, now);
  const card =
    done.owned.kind === 'REFUND'
      ? view?.request
      : view?.orderHelp.find((candidate) => candidate.caseId === done.owned.id);
  if (!card) throw notFound('That request');
  return card;
}

// ------------------------------------------------------------------ the view (S1, S3)

type PhotoRef = { uploadId: string | null; deletedAt: Date | null };
type OwnUpload = Awaited<ReturnType<typeof repo.findOwnUploads>>[number];

/** The caller's own uploads behind these photos, read in the transaction. */
async function photoUploads(ctx: DbContext, photos: readonly PhotoRef[]): Promise<OwnUpload[]> {
  const ids = photos.flatMap((photo) =>
    photo.uploadId && !photo.deletedAt ? [photo.uploadId] : [],
  );
  return ids.length > 0 ? repo.findOwnUploads(ctx, ids) : [];
}

/** Short links for the photos, signed after the transaction (signing reads nothing). */
async function photoLinks(
  photos: readonly PhotoRef[],
  uploads: readonly OwnUpload[],
): Promise<Map<string, PhotoLink>> {
  const entries = await Promise.all(
    photos.flatMap((photo) => {
      const { uploadId } = photo;
      if (!uploadId) return [];
      const upload = uploads.find((candidate) => candidate.id === uploadId);
      return [
        (async (): Promise<[string, PhotoLink]> => {
          if (photo.deletedAt || !upload || upload.status === 'DELETED') {
            return [uploadId, { uploadId, status: 'deleted', url: null, expiresAt: null }];
          }
          if (upload.status === 'READY') {
            return [
              uploadId,
              {
                uploadId,
                status: 'ready',
                url: await presignDownload('PRIVATE', upload.key, PHOTO_LINK_SECONDS),
                expiresAt: new Date(Date.now() + PHOTO_LINK_SECONDS * 1000).toISOString(),
              },
            ];
          }
          return [
            uploadId,
            {
              uploadId,
              status: upload.status === 'REJECTED' ? 'refused' : 'checking',
              url: null,
              expiresAt: null,
            },
          ];
        })(),
      ];
    }),
  );
  const links = new Map<string, PhotoLink>(entries);
  return links;
}

const linkOf = (links: Map<string, PhotoLink>, uploadId: string | null): PhotoLink[] =>
  uploadId
    ? [links.get(uploadId) ?? { uploadId, status: 'deleted', url: null, expiresAt: null }]
    : [];

function requestCard(
  row: repo.CustomerCaseRow,
  order: repo.HelpOrderRow,
  figures: Figures,
  clock: StoreClock,
  links: Map<string, PhotoLink>,
): RequestCardDTO {
  const route: MoneyRoute = asRoute(row.refundRequest?.route) ?? figures.route;
  const state = cardState({
    status: asStatus(row.status),
    outcome: row.outcome,
    reviewed: row.reviewedAt !== null,
    route,
    moneyState: row.moneyState,
    decisionOutcome: row.decision?.outcome ?? null,
  });
  const lastRefund = row.refundPayments[0] ?? null;
  const question = row.messages.findLast((message) => message.isQuestion)?.body ?? null;
  const total = row.decision?.totalCents ?? 0;
  const creditExpires = row.credit?.endsAt
    ? expiresOnWords(row.credit.endsAt, clock.timeZone)
    : null;
  const reason = row.decision?.reasonCode
    ? wordOf(REJECT_WORDS, row.decision.reasonCode) || (row.decision.message ?? null)
    : null;
  const words = requestCardWords({
    state,
    sentAt: row.sentAt,
    timeZone: clock.timeZone,
    totalCents: total,
    askedCents: row.askedCents ?? 0,
    cardWords: figures.cardWords,
    creditExpires,
    refundedAt: lastRefund?.status === 'SUCCEEDED' ? lastRefund.settledAt : null,
    withdrawnAt: row.status === 'WITHDRAWN' ? row.closedAt : null,
    question,
    reason,
    phoneDisplay: clock.phoneDisplay,
    storeClosesWords: clock.closesWords,
  });
  const itemOf = (id: string | null) => order.items.find((item) => item.id === id);
  const asked = row.requestLines.map((line) => {
    const item = itemOf(line.orderItemId);
    const problem = isProblem(line.problem) ? line.problem : 'other';
    const lineWords =
      line.kind === 'dish' && item
        ? dishLineWords(item.title, problem, line.count, item.quantity)
        : line.kind === 'delivery-fee'
          ? LATE_LINE
          : NEVER_ARRIVED_LINE;
    return { lineId: line.id, words: lineWords, figureWords: formatPrice(line.figureCents) };
  });
  const open = ['SENT', 'IN_REVIEW', 'NEEDS_INFO'].includes(row.status);
  const decided =
    row.decision && ['APPROVED', 'PART_APPROVED', 'REJECTED', 'CLOSED'].includes(row.status);
  return {
    caseId: row.id,
    state,
    sentAt: row.sentAt.toISOString(),
    version: row.version,
    kind: asRequestKind(row.refundRequest?.requestKind),
    headingWords: words.heading,
    lineWords: words.line,
    asked,
    note: row.refundRequest?.note ?? null,
    photos: row.photos
      .filter((photo) => !photo.messageId)
      .flatMap((photo) => linkOf(links, photo.uploadId)),
    messages: row.messages.map((message) => ({
      id: message.id,
      from: message.author === 'customer' ? 'you' : 'support',
      at: message.createdAt.toISOString(),
      text: message.body,
      photos: row.photos
        .filter((photo) => photo.messageId === message.id)
        .flatMap((photo) => linkOf(links, photo.uploadId)),
      isQuestion: message.isQuestion,
      askedForPhoto: message.askedForPhoto,
    })),
    outcome:
      decided && row.decision
        ? {
            lines: row.decision.lines.flatMap((line) => {
              const requestLine = row.requestLines.find(
                (candidate) => candidate.id === line.requestLineId,
              );
              const item = itemOf(line.orderItemId);
              const lineWords =
                line.kind === 'delivery-fee'
                  ? 'Delivery fee'
                  : line.kind === 'tip'
                    ? 'Tip'
                    : line.kind === 'whole-order'
                      ? NEVER_ARRIVED_LINE
                      : requestLine && item
                        ? dishLineWords(
                            item.title,
                            isProblem(requestLine.problem) ? requestLine.problem : 'other',
                            requestLine.count,
                            item.quantity,
                          )
                        : (item?.title ?? 'Dish');
              if (line.approvedCents === 0 && !requestLine) return [];
              return [
                {
                  words: lineWords,
                  approvedWords:
                    line.approvedCents === line.figureCents || !requestLine
                      ? formatPrice(line.approvedCents)
                      : `${formatPrice(line.approvedCents)} of ${formatPrice(line.figureCents)}`,
                },
              ];
            }),
            totalWords: formatPrice(total),
            whereWords:
              route === 'credit' ||
              route === 'demo' ||
              row.moneyState === 'credit-instead' ||
              row.decision.route === 'credit-instead'
                ? 'as Foodz credit'
                : whereWords(route, figures.cardWords),
            message: row.decision.reasonCode ? null : row.decision.message,
            credit: row.credit
              ? { amountWords: formatPrice(row.credit.value), expiresWords: creditExpires ?? '' }
              : null,
            refund:
              lastRefund && row.decision.route === 'card'
                ? {
                    state:
                      lastRefund.status === 'SUCCEEDED'
                        ? 'refunded'
                        : lastRefund.status === 'FAILED'
                          ? 'delayed'
                          : 'refunding',
                    at: lastRefund.settledAt?.toISOString() ?? null,
                  }
                : null,
            reasonWords: row.status === 'REJECTED' ? reason : null,
          }
        : null,
    actions: {
      reply: row.status === 'NEEDS_INFO',
      addMessage: open,
      withdraw: open,
      photosLeft: Math.max(0, Math.min(3, 9 - row.photoCount)),
    },
  };
}

function orderHelpCard(row: repo.CustomerCaseRow): OrderHelpCard {
  const kind = row.orderHelp?.kind === 'late' ? 'late' : 'cancel';
  const state = ['SENT', 'IN_REVIEW'].includes(row.status)
    ? 'sent'
    : row.outcome === 'answered' || row.outcome === 'cant-cancel'
      ? 'answered'
      : 'closed';
  const reply = row.messages.findLast((message) => message.author !== 'customer');
  const words = orderHelpWords(kind, state, row.outcome, reply?.body ?? null);
  return {
    caseId: row.id,
    kind,
    state,
    sentAt: row.sentAt.toISOString(),
    headingWords: words.heading,
    lineWords: words.line,
    reply: reply?.body ? { text: reply.body, at: reply.createdAt.toISOString() } : null,
    version: row.version,
  };
}

/**
 * `OrderProgress.help` (contract §4.2): what "Get help" offers on her own order now, the request
 * card, the courier report and the order-help cards. Null for anyone but the order's customer.
 */
export async function getOrderHelpView(
  actor: UserActor,
  orderId: string,
  now = new Date(),
): Promise<OrderHelpView | null> {
  if (isStaff(actor.role)) return null;
  const clock = await storeClock(now);
  const loaded = await runAs(actor, async (ctx) => {
    const order = await repo.findOrderForHelp(ctx, orderId);
    if (!order || order.userId !== actor.userId) return null;
    const store = await repo.findStore(ctx);
    const figures = await figuresOf(ctx, order, store?.taxRateBps ?? 700);
    const cases = await repo.findCustomerCases(ctx, orderId);
    const report = await repo.findOwnReport(ctx, orderId);
    const reportPhotos = report ? await repo.findOwnReportPhotos(ctx, report.caseId) : [];
    const photos = [...cases.flatMap((row) => row.photos), ...reportPhotos];
    const uploads = await photoUploads(ctx, photos);
    return { order, figures, cases, report, reportPhotos, photos, uploads };
  });
  if (!loaded) return null;
  const courier = await runAsSystem('help courier', (ctx) => repo.findCourierOf(ctx, orderId));
  const { order, figures, cases, report, reportPhotos } = loaded;
  const links = await photoLinks(loaded.photos, loaded.uploads);
  const refundCases = cases.filter((row) => row.kind === 'REFUND');
  const own = refundCases.findLast((row) => row.filedBy === 'customer');
  const requestRow = own ?? refundCases.at(-1) ?? null;
  const timings = supportTimings();
  const offers = helpOffers(
    {
      status: order.status,
      placedAt: order.placedAt,
      arrivalToMinutes: order.arrivalToMinutes,
      pickedUpAt: order.pickedUpAt,
      deliveredAt: order.deliveredAt,
      disputed: order.disputeStatus === 'OPEN' || order.disputeStatus === 'LOST',
      hasCourier: Boolean(courier?.courier),
      courierIsCustomer: courier?.courier?.userId === actor.userId,
      refundCase: refundCases.length > 0,
      courierReport: report !== null,
      orderHelp: {
        cancel: cases.some((row) => row.orderHelp?.kind === 'cancel'),
        late: cases.some((row) => row.orderHelp?.kind === 'late'),
      },
    },
    now,
    timings,
  );
  const promisedEnd = promisedEndOf(order);
  const promisedFrom =
    order.placedAt && order.arrivalFromMinutes !== null
      ? new Date(order.placedAt.getTime() + order.arrivalFromMinutes * 60_000)
      : null;
  const window =
    offers.window && order.deliveredAt
      ? {
          ...offers.window,
          ...windowWords(
            offers.window.endsAt,
            order.deliveredAt,
            now,
            clock.timeZone,
            clock.phoneDisplay,
          ),
        }
      : null;
  const category: ReportCategory | undefined = report?.category;
  return {
    asOf: now.toISOString(),
    offers: offers.offers,
    lateWords:
      offers.lateMinutes !== null && order.deliveredAt && promisedEnd
        ? lateWords(order.deliveredAt, promisedEnd, offers.lateMinutes, clock.timeZone)
        : null,
    onTimeWords:
      offers.lateMinutes === null && order.deliveredAt && promisedEnd
        ? onTimeWords(order.deliveredAt, promisedFrom, promisedEnd, clock.timeZone)
        : null,
    window: window
      ? {
          endsAt: window.endsAt.toISOString(),
          endsWords: window.endsWords,
          minutesLeft: window.minutesLeft,
          closed: window.closed,
          closedWords: window.closedWords,
        }
      : null,
    courierWindow: offers.courierWindow
      ? {
          endsAt: offers.courierWindow.endsAt?.toISOString() ?? null,
          closed: offers.courierWindow.closed,
        }
      : null,
    kitchenClosed: clock.isOpen
      ? null
      : { opensWords: clock.opensWords ?? 'soon', words: KITCHEN_CLOSED_WORDS },
    disputed: order.disputeStatus === 'OPEN' || order.disputeStatus === 'LOST',
    disputeWords:
      order.disputeStatus === 'OPEN' || order.disputeStatus === 'LOST' ? DISPUTE_WORDS : null,
    request: requestRow ? requestCard(requestRow, order, figures, clock, links) : null,
    extraRefunds: refundCases
      .filter((row) => row !== requestRow && row.decision && row.decision.totalCents > 0)
      .map((row) => ({
        cents: row.decision?.totalCents ?? 0,
        at: (row.decidedAt ?? row.sentAt).toISOString(),
        words: `Refund by phone · ${formatPrice(row.decision?.totalCents ?? 0)}`,
      })),
    courierReport:
      report && category
        ? {
            caseId: report.caseId,
            state: report.reviewedAt ? 'reviewed' : 'sent',
            category,
            categoryWords: CATEGORY_WORDS[category],
            text: report.description,
            photos: reportPhotos.flatMap((photo) => linkOf(links, photo.uploadId)),
            canAskRefund: category === 'FOOD_TAMPERED' && offers.offers.includes('food'),
            words: report.reviewedAt ? REPORT_REVIEWED_WORDS : REPORT_SENT_WORDS,
          }
        : null,
    orderHelp: cases.filter((row) => row.kind === 'ORDER_HELP').map(orderHelpCard),
    courierFirstName: courier?.courier ? firstNameOf(courier.courier.user.name) : null,
    dishes: order.items.map((item) => ({
      orderItemId: item.id,
      title: item.title,
      quantity: item.quantity,
      priceWords: `${item.title} × ${item.quantity} · ${formatPrice(item.unitPriceCents * item.quantity)}`,
      imageUrl: item.menuItem.images[0] ?? null,
    })),
    paidWith: order.paymentMethod === 'CASH' ? 'cash' : 'card',
    cardWords: figures.cardWords,
    store: { phone: clock.phone, phoneDisplay: clock.phoneDisplay },
    demo: actor.isDemo,
    version: Math.max(0, ...cases.map((row) => row.version)),
  };
}

/** `OrderSummary.help` for the Orders list (S1.6): the newest refund request's word. */
export async function orderListHelp(
  actor: UserActor,
  orderIds: readonly string[],
): Promise<Map<string, OrderSummaryHelp>> {
  const words = new Map<string, OrderSummaryHelp>();
  if (orderIds.length === 0 || isStaff(actor.role)) return words;
  const rows = await runAs(actor, (ctx) => repo.findListCases(ctx, orderIds));
  for (const row of rows) {
    const cents = row.decision?.totalCents ?? null;
    let word: OrderSummaryHelp = null;
    switch (row.status) {
      case 'SENT':
      case 'IN_REVIEW':
        word = { word: 'requested', cents: null };
        break;
      case 'NEEDS_INFO':
        word = { word: 'moreInfo', cents: null };
        break;
      case 'ON_HOLD':
        word = { word: 'onHold', cents: null };
        break;
      case 'REJECTED':
        word = { word: 'notApproved', cents: null };
        break;
      case 'APPROVED':
      case 'PART_APPROVED':
        word =
          row.moneyState === 'credited' || row.moneyState === 'credit-instead'
            ? { word: 'credit', cents }
            : row.moneyState === 'refunded' || row.moneyState === 'sample'
              ? { word: 'refunded', cents }
              : { word: 'refunding', cents };
        break;
      default:
        word = null;
    }
    words.set(row.orderId, word);
  }
  return words;
}

// ------------------------------------------------------------------ store credit (S5.1)

/** S5.1: her credits, available ones biggest first, past ones newest first. Never the code. */
export async function listMyCredits(actor: UserActor, now = new Date()): Promise<MyCredits> {
  requireCustomer(actor);
  const clock = await storeClock(now);
  const rows = await runAs(actor, (ctx) => repo.findOwnCredits(ctx, actor.userId));
  const available: MyCredits['available'] = [];
  const past: MyCredits['past'] = [];
  for (const row of rows) {
    const redeemed = row.redemptions.find((redemption) => redemption.status === 'REDEEMED');
    const held = row.redemptions.find((redemption) => redemption.status === 'RESERVED');
    const expired = row.endsAt !== null && row.endsAt.getTime() <= now.getTime();
    if (row.removedAt) {
      past.push({
        id: row.id,
        cents: row.value,
        state: 'removed',
        orderNumber: null,
        at: row.removedAt.toISOString(),
        removedReasonWords:
          row.removedReason === 'other' && row.removedMessage
            ? row.removedMessage
            : (wordOf(REMOVED_REASON_WORDS, row.removedReason) ?? REMOVED_REASON_WORDS.other),
      });
    } else if (redeemed || row.usedCount > 0) {
      past.push({
        id: row.id,
        cents: row.value,
        state: 'used',
        orderNumber: redeemed?.order.number ?? null,
        at: (redeemed?.updatedAt ?? row.createdAt).toISOString(),
        removedReasonWords: null,
      });
    } else if (expired || !row.isActive) {
      past.push({
        id: row.id,
        cents: row.value,
        state: 'expired',
        orderNumber: null,
        at: (row.endsAt ?? row.createdAt).toISOString(),
        removedReasonWords: null,
      });
    } else {
      available.push({
        id: row.id,
        cents: row.value,
        sourceOrderNumber: row.sourceOrder?.number ?? null,
        parent: row.parentCoupon ? { cents: row.parentCoupon.value } : null,
        expiresAt: (row.endsAt ?? now).toISOString(),
        expiresOnWords: row.endsAt ? expiresOnWords(row.endsAt, clock.timeZone) : '',
        hold: held
          ? { orderNumber: held.order.number, freesAt: held.order.expiresAt?.toISOString() ?? null }
          : null,
      });
    }
  }
  // Newest first, as read (S5.1); the cart lists its own, biggest first.
  return {
    availableCents: available
      .filter((credit) => !credit.hold)
      .reduce((sum, credit) => sum + credit.cents, 0),
    available,
    past,
  };
}
