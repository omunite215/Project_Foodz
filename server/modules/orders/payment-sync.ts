import 'server-only';
import { z } from 'zod';
import { type DbContext, runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { audit, auditOnce } from '@/server/modules/audit/service';
import { getStoreStatus } from '@/server/modules/menu/service';
import {
  getInstanceTag,
  recordWebhookEvent,
  requireGateway,
} from '@/server/modules/payments/service';
import type { WebhookOutcome } from '@/server/modules/payments/schema';
import { type IntentState, paymentGateway } from '@/server/payments/stripe';
import { alertDisputeAfterMoney, restartDisputeClocks } from '@/server/modules/support/live';
import { redis, waitUntilReady } from '@/server/redis';
import { type OrderEffect, runEffects } from './effects';
import type { OrderEmailKind } from './emails';
import {
  addEvent,
  caseRefundCents,
  attemptKeyTaken,
  countCustomerUses,
  dishesStillOrderable,
  findCustomer,
  findDueUnpaid,
  findEvents,
  findOrderForPayment,
  findOrderIdByIntent,
  findRedemption,
  findUnsettledRefunds,
  forceCouponUse,
  lockCouponLimits,
  lockCustomerOrders,
  lockOrder,
  type OrderPaymentRow,
  returnCouponUse,
  setPaymentIntent,
  setRedemptionStatus,
  updateOrder,
} from './repo';
import type { LateRefundWhy } from './schema';
import { codeStillFits, decideExpiry, decideLatePayment, decidePayment } from './state';

/*
 * One idempotent step for everything Stripe says about a payment (B6, B7): the webhook, the
 * order page's direct check, the expiry job and the refund job all end up here. Each runs in a
 * transaction that locks the order row, decides with the pure rules in state.ts, writes the
 * change and its timeline entry, and returns follow-ups (emails, refunds) that run only after
 * the commit. Whichever path gets there first acts; the others find nothing left to do.
 */

type Source = 'stripe' | 'check' | 'expiry' | 'customer' | 'refund-job';

interface StepResult {
  outcome: WebhookOutcome;
  effects: OrderEffect[];
}

const UNCHANGED: StepResult = { outcome: 'unchanged', effects: [] };

/** Every applied change is announced on the order's realtime channels (F5 contract 5). */
const published = (
  orderId: string,
  at: Date,
  fromStatus?: OrderPaymentRow['status'],
): OrderEffect => ({
  kind: 'publish',
  orderId,
  at: at.toISOString(),
  ...(fromStatus && { fromStatus }),
});
const orderIdSchema = z.uuid();
/** The cancellation's timeline entry says whether its email already promised the refund (D45). */
const announcedSchema = z.object({ refundAnnounced: z.boolean().optional() });

async function startStep(
  ctx: DbContext,
  event: { id: string; type: string } | undefined,
): Promise<boolean> {
  return event ? recordWebhookEvent(ctx, event.id, event.type) : true;
}

// ------------------------------------------------------------------ codes

async function redeemCode(ctx: DbContext, orderId: string) {
  const redemption = await findRedemption(ctx, orderId);
  if (redemption?.status !== 'RESERVED') return;
  await setRedemptionStatus(ctx, orderId, 'REDEEMED');
  await noteCreditUse(ctx, orderId, redemption);
}

/** F10 (Q7.2): the order that spends a store credit says so on its timeline (staff and her). */
async function noteCreditUse(
  ctx: DbContext,
  orderId: string,
  redemption: NonNullable<Awaited<ReturnType<typeof findRedemption>>>,
) {
  if (!redemption.coupon.isStoreCredit) return;
  await addEvent(ctx, {
    orderId,
    type: 'credit-used',
    data: {
      cents: redemption.discountCents,
      sourceOrderNumber: redemption.coupon.sourceOrder?.number ?? null,
    },
  });
}

/** Gives the order's code back; a used-up code opened again is reported (F12 §13.6). */
async function releaseCode(ctx: DbContext, orderId: string): Promise<OrderEffect[]> {
  const redemption = await findRedemption(ctx, orderId);
  if (!redemption || redemption.status === 'RELEASED') return [];
  await setRedemptionStatus(ctx, orderId, 'RELEASED');
  const { reopened } = await returnCouponUse(ctx, redemption.couponId);
  return reopened ? [{ kind: 'couponBoundary', couponId: redemption.couponId, usedUp: false }] : [];
}

/**
 * The order's code as a late payment finds it (security S11). A use that was given back is read
 * under the code's row lock; this customer's other uses are stable under the customer's order
 * lock, which the payment step already holds.
 */
async function lateCodeFacts(ctx: DbContext, order: OrderPaymentRow) {
  const redemption = await findRedemption(ctx, order.id);
  if (!redemption) return null;
  if (redemption.status !== 'RELEASED') {
    return { released: false, customerUses: 0, perUserLimit: null, usedCount: 0, usageLimit: null };
  }
  const limits = await lockCouponLimits(ctx, redemption.couponId);
  if (!limits) return null;
  const customerUses =
    limits.perUserLimit === null
      ? 0
      : await countCustomerUses(ctx, redemption.couponId, order.userId);
  return { released: true, customerUses, ...limits };
}

/** U10: a revived order keeps its code at the price paid, even past the code's limit. */
async function honourCode(ctx: DbContext, orderId: string) {
  const redemption = await findRedemption(ctx, orderId);
  if (!redemption) return;
  if (redemption.status === 'RELEASED') {
    await forceCouponUse(ctx, redemption.couponId);
    const { usageLimit, usedCount } = redemption.coupon;
    if (usageLimit !== null && usedCount + 1 > usageLimit) {
      logger.warn({ orderId }, 'late payment kept its code past the usage limit');
    }
  }
  if (redemption.status !== 'REDEEMED') {
    await setRedemptionStatus(ctx, orderId, 'REDEEMED');
    await noteCreditUse(ctx, orderId, redemption);
  }
}

// ------------------------------------------------------------------ PaymentIntents

const cardChange = (intent: IntentState) => ({
  cardBrand: intent.card?.brand ?? null,
  cardLast4: intent.card?.last4 ?? null,
  stripePaymentMethodId: intent.paymentMethodId,
});

async function decideAndApply(
  ctx: DbContext,
  order: OrderPaymentRow,
  intent: IntentState,
  source: Source,
  facts: { storeOpen: boolean; now: Date },
): Promise<StepResult> {
  const decision = decidePayment(order, intent);
  const { now } = facts;
  const actor = { actor: source };

  switch (decision.kind) {
    case 'place': {
      await updateOrder(ctx, order.id, order.version, {
        status: 'PLACED',
        paymentStatus: 'PAID',
        placedAt: now,
        ...cardChange(intent),
      });
      await redeemCode(ctx, order.id);
      await addEvent(ctx, {
        orderId: order.id,
        type: 'paid',
        data: { ...actor, amountCents: intent.amountReceivedCents },
      });
      await addEvent(ctx, {
        orderId: order.id,
        type: 'placed',
        fromStatus: 'PENDING_PAYMENT',
        toStatus: 'PLACED',
        data: { ...actor, method: 'card' },
      });
      const effects: OrderEffect[] = [
        { kind: 'email', orderId: order.id, email: 'receipt', change: 'placed' },
      ];
      if (intent.card?.livemode && intent.card.fingerprint) {
        effects.push({
          kind: 'cardFingerprint',
          userId: order.userId,
          fingerprint: intent.card.fingerprint,
        });
      }
      if (intent.saveCard && intent.customerId && intent.paymentMethodId) {
        effects.push({
          kind: 'keepCard',
          customerId: intent.customerId,
          paymentMethodId: intent.paymentMethodId,
          fingerprint: intent.card?.fingerprint ?? null,
        });
      }
      return { outcome: 'applied', effects };
    }

    case 'fail': {
      await updateOrder(ctx, order.id, order.version, { status: 'FAILED' });
      const released = await releaseCode(ctx, order.id);
      await addEvent(ctx, {
        orderId: order.id,
        type: 'payment-failed',
        fromStatus: 'PENDING_PAYMENT',
        toStatus: 'FAILED',
        data: { ...actor, code: decision.decline.code, declineCode: decision.decline.declineCode },
      });
      const effects: OrderEffect[] = [...released];
      if (intent.status !== 'canceled') {
        effects.push({ kind: 'cancelIntent', paymentIntentId: intent.id });
        effects.push({ kind: 'decline', userId: order.userId, paymentIntentId: intent.id });
      }
      return { outcome: 'applied', effects };
    }

    case 'late': {
      const keyFree =
        !order.attemptKey ||
        !(await attemptKeyTaken(ctx, order.userId, order.attemptKey, order.id));
      const account = await findCustomer(ctx, order.userId);
      const code = await lateCodeFacts(ctx, order);
      const dishes = await dishesStillOrderable(ctx, order.id);
      const verdict = decideLatePayment({
        dishesAvailable: dishes.ok,
        storeOpen: facts.storeOpen,
        attemptKeyFree: keyFree,
        accountActive: Boolean(account && !account.deletedAt && !account.banned),
        codeFits: codeStillFits(code, order.status === 'FAILED' ? 'declined' : 'expired'),
      });
      if (verdict === 'revive') {
        await updateOrder(ctx, order.id, order.version, {
          status: 'PLACED',
          paymentStatus: 'PAID',
          placedAt: now,
          cancelledAt: null,
          cancelReason: null,
          ...cardChange(intent),
        });
        await honourCode(ctx, order.id);
        await addEvent(ctx, {
          orderId: order.id,
          type: 'revived',
          fromStatus: order.status,
          toStatus: 'PLACED',
          data: { ...actor, amountCents: intent.amountReceivedCents },
        });
        logger.warn({ orderId: order.id }, 'late payment: order placed after all');
        return {
          outcome: 'applied',
          effects: [{ kind: 'email', orderId: order.id, email: 'receipt-late', change: 'revived' }],
        };
      }
      await updateOrder(ctx, order.id, order.version, {
        paymentStatus: 'PAID',
        autoRefundReason: 'late-payment',
        ...cardChange(intent),
      });
      // F12.5 (§9.3): why it couldn't be placed, for the page and the refund email.
      const why: LateRefundWhy | null = dishes.why ?? (facts.storeOpen ? null : { kind: 'closed' });
      await addEvent(ctx, {
        orderId: order.id,
        type: 'late-payment',
        data: { ...actor, amountCents: intent.amountReceivedCents, refund: true, why },
      });
      logger.warn({ orderId: order.id }, 'late payment: refunding in full');
      return { outcome: 'applied', effects: [{ kind: 'refund', orderId: order.id }] };
    }

    case 'refundUnwanted': {
      await updateOrder(ctx, order.id, order.version, {
        paymentStatus: 'PAID',
        autoRefundReason: 'customer-cancel',
        ...cardChange(intent),
      });
      await addEvent(ctx, {
        orderId: order.id,
        type: 'late-payment',
        data: { ...actor, amountCents: intent.amountReceivedCents, refund: true },
      });
      return { outcome: 'applied', effects: [{ kind: 'refund', orderId: order.id }] };
    }

    case 'mismatch': {
      await updateOrder(ctx, order.id, order.version, {
        ...(order.status === 'PENDING_PAYMENT' && { status: 'FAILED' as const }),
        paymentStatus: 'PAID',
        autoRefundReason: 'mismatch',
        ...cardChange(intent),
      });
      const released = await releaseCode(ctx, order.id);
      await addEvent(ctx, {
        orderId: order.id,
        type: 'mismatch',
        data: {
          ...actor,
          amountReceivedCents: intent.amountReceivedCents,
          currency: intent.currency,
          expectedCents: order.totalCents,
        },
      });
      logger.error(
        { orderId: order.id, received: intent.amountReceivedCents, expected: order.totalCents },
        'stripe payment does not match its order; refunding',
      );
      return { outcome: 'applied', effects: [{ kind: 'refund', orderId: order.id }, ...released] };
    }

    case 'none':
    default:
      if (order.paymentStatus === 'PAID' && !order.cardBrand && intent.card) {
        await updateOrder(ctx, order.id, order.version, cardChange(intent));
      }
      return UNCHANGED;
  }
}

/**
 * Applies what a PaymentIntent says to its order. Payments from another machine sharing the
 * Stripe test account, or for an order this database doesn't hold, change nothing (S10.7).
 */
export async function applyIntent(
  intent: IntentState,
  options: { source: Source; event?: { id: string; type: string }; now?: Date },
): Promise<{ outcome: WebhookOutcome; orderId: string | null }> {
  const now = options.now ?? new Date();
  if (intent.metadata.instance !== (await getInstanceTag())) {
    return { outcome: 'other-instance', orderId: null };
  }
  const parsedId = orderIdSchema.safeParse(intent.metadata.orderId);
  if (!parsedId.success) return { outcome: 'unknown-order', orderId: null };
  const orderId = parsedId.data;
  const storeOpen = (await getStoreStatus(now)).isOpen;

  const result = await runAsSystem('stripe payment', async (ctx): Promise<StepResult> => {
    if (!(await startStep(ctx, options.event))) return { outcome: 'duplicate', effects: [] };
    const owner = await findOrderForPayment(ctx, orderId);
    if (!owner) return { outcome: 'unknown-order', effects: [] };
    // Checkout and account deletion hold the same lock, so a payment never lands beside either
    // (B21). Taken before the order row, in the same order as checkout, so they can't deadlock.
    await lockCustomerOrders(ctx, owner.userId);
    const order = await lockOrder(ctx, orderId);
    if (!order || (order.stripePaymentIntentId && order.stripePaymentIntentId !== intent.id)) {
      return { outcome: 'unknown-order', effects: [] };
    }
    if (!order.stripePaymentIntentId) await setPaymentIntent(ctx, order.id, intent.id);
    const step = await decideAndApply(ctx, order, intent, options.source, { storeOpen, now });
    return step.outcome === 'applied'
      ? { ...step, effects: [...step.effects, published(order.id, now, order.status)] }
      : step;
  });
  await runEffects(result.effects);
  return { outcome: result.outcome, orderId };
}

// ------------------------------------------------------------------ refunds and disputes

export function refundEmail(reason: string | null, announced: boolean): OrderEmailKind | null {
  switch (reason) {
    case 'late-payment':
      return 'late-refund';
    case 'mismatch':
      return 'mismatch-refund';
    // D45: the cancellation email (hers, or the store's, F5) already said the money is coming
    // back.
    case 'customer-cancel':
    case 'staff-cancel':
      return announced ? null : 'refunded';
    default:
      return 'refunded';
  }
}

/**
 * Stripe's refunded total for a payment (S10.1): REFUNDED or PARTIALLY_REFUNDED, a timeline
 * entry and one email per refund. Older or repeated totals change nothing.
 */
export async function applyRefund(input: {
  paymentIntentId: string;
  refundedCents: number;
  chargedCents: number;
  event?: { id: string; type: string };
  now?: Date;
  /**
   * F10 (M4.2): the total was read from Stripe just now, so it may also go down: a refund Stripe
   * accepted can fail later, and then it no longer counts. Event totals only ever go up.
   */
  authoritative?: boolean;
}): Promise<WebhookOutcome> {
  const now = input.now ?? new Date();
  const found = await runAsSystem('stripe refund', (ctx) =>
    findOrderIdByIntent(ctx, input.paymentIntentId),
  );
  if (!found) return 'unknown-order';

  // A refund can arrive before the success it refunds (S10.3): catch up with Stripe first.
  const before = await runAsSystem('stripe refund', (ctx) => findOrderForPayment(ctx, found.id));
  const gateway = paymentGateway();
  if (before?.status === 'PENDING_PAYMENT' && gateway) {
    await applyIntent(await gateway.retrieveIntent(input.paymentIntentId), {
      source: 'stripe',
      now,
    });
  }

  const result = await runAsSystem('stripe refund', async (ctx): Promise<StepResult> => {
    if (!(await startStep(ctx, input.event))) return { outcome: 'duplicate', effects: [] };
    const order = await lockOrder(ctx, found.id);
    if (!order || input.refundedCents === order.refundedCents) return UNCHANGED;
    if (input.refundedCents < order.refundedCents) {
      if (!input.authoritative) return UNCHANGED;
      await updateOrder(ctx, order.id, order.version, {
        refundedCents: input.refundedCents,
        paymentStatus: input.refundedCents === 0 ? 'PAID' : 'PARTIALLY_REFUNDED',
      });
      return { outcome: 'applied', effects: [published(order.id, now)] };
    }
    const delta = input.refundedCents - order.refundedCents;
    await updateOrder(ctx, order.id, order.version, {
      refundedCents: input.refundedCents,
      paymentStatus: input.refundedCents >= input.chargedCents ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
    });
    await addEvent(ctx, {
      orderId: order.id,
      type: 'refunded',
      data: { amountCents: delta, totalRefundedCents: input.refundedCents },
    });
    const cancellations = [
      ...(await findEvents(ctx, order.id, 'cancelled')),
      ...(await findEvents(ctx, order.id, 'refused')),
    ];
    const announced = cancellations.some(
      (event) => announcedSchema.safeParse(event.data).data?.refundAnnounced === true,
    );
    // F10 (S4.1): a support decision already emailed the customer about its card refund.
    const fromCase = (await caseRefundCents(ctx, order.id)) > 0;
    const email = fromCase ? null : refundEmail(order.autoRefundReason, announced);
    const effects: OrderEffect[] = email
      ? [
          {
            kind: 'email',
            orderId: order.id,
            email,
            change: `refund-${input.refundedCents}`,
            refundCents: delta,
            at: now.toISOString(),
          },
        ]
      : [];
    return { outcome: 'applied', effects: [...effects, published(order.id, now)] };
  });
  await runEffects(result.effects);
  return result.outcome;
}

/** A dispute opened or closed by the customer's bank (S10.1, S10.6). Nothing is emailed. */
export async function applyDispute(input: {
  paymentIntentId: string;
  phase: 'created' | 'closed';
  status: string;
  event?: { id: string; type: string };
  now?: Date;
}): Promise<WebhookOutcome> {
  const now = input.now ?? new Date();
  const found = await runAsSystem('stripe dispute', (ctx) =>
    findOrderIdByIntent(ctx, input.paymentIntentId),
  );
  if (!found) return 'unknown-order';
  const result = await runAsSystem('stripe dispute', async (ctx): Promise<StepResult> => {
    if (!(await startStep(ctx, input.event))) return { outcome: 'duplicate', effects: [] };
    const order = await lockOrder(ctx, found.id);
    if (!order) return UNCHANGED;
    if (input.phase === 'created') {
      await updateOrder(ctx, order.id, order.version, {
        disputeStatus: 'OPEN',
        disputeOpenedAt: now,
        disputeClosedAt: null,
      });
      await addEvent(ctx, {
        orderId: order.id,
        type: 'dispute-opened',
        data: { status: input.status },
      });
    } else {
      const disputeStatus =
        input.status === 'won' ? 'WON' : input.status === 'lost' ? 'LOST' : ('NONE' as const);
      await updateOrder(ctx, order.id, order.version, { disputeStatus, disputeClosedAt: now });
      await addEvent(ctx, {
        orderId: order.id,
        type: 'dispute-closed',
        data: { status: input.status },
      });
    }
    logger.warn({ orderId: order.id, phase: input.phase, status: input.status }, 'card dispute');
    return { outcome: 'applied', effects: [published(order.id, now)] };
  });
  await runEffects(result.effects);
  // F10 (M8.3): staff hear when a dispute follows a support refund or credit.
  if (result.outcome === 'applied' && input.phase === 'created')
    await alertDisputeAfterMoney(found.id);
  // F10 (M8.2): held requests come back with a fresh clock counted in open time.
  if (result.outcome === 'applied' && input.phase === 'closed' && input.status === 'won') {
    await restartDisputeClocks(found.id);
  }
  return result.outcome;
}

/**
 * The refund job: refunds what Stripe holds for a payment Foodz decided to give back
 * (cancellation, late payment, mismatch), once, and records it. Audited with the amount.
 */
export async function processAutoRefund(
  orderId: string,
  now = new Date(),
): Promise<'refunded' | 'none'> {
  const order = await runAsSystem('refund', (ctx) => findOrderForPayment(ctx, orderId));
  if (!order?.autoRefundReason || !order.stripePaymentIntentId) return 'none';
  if (order.paymentStatus === 'REFUNDED') return 'none';
  const gateway = requireGateway();
  const intent = await gateway.retrieveIntent(order.stripePaymentIntentId);
  const remaining = intent.amountReceivedCents - intent.refundedCents;
  let refunded = intent.refundedCents;
  if (remaining > 0) {
    const refund = await gateway.refund({
      paymentIntentId: intent.id,
      amountCents: remaining,
      reason: order.autoRefundReason,
      orderId,
      idempotencyKey: `refund-${orderId}-${order.autoRefundReason}`,
    });
    // Keyed on Stripe's refund id: a replay that gets the same refund back logs nothing more
    // (security S15).
    await runAsSystem('refund', (ctx) =>
      auditOnce(
        ctx,
        {
          action: 'order.refund-issued',
          targetType: 'order',
          targetId: orderId,
          data: {
            amountCents: remaining,
            reason: order.autoRefundReason,
            status: refund.status,
            refundId: refund.id,
          },
        },
        'refundId',
      ),
    );
    if (refund.status === 'failed' || refund.status === 'canceled') {
      logger.error({ orderId }, 'automatic refund failed');
      throw new Error('The refund did not go through.');
    }
    if (refund.status === 'succeeded') refunded += refund.amountCents;
  }
  if (refunded > order.refundedCents) {
    await applyRefund({
      paymentIntentId: intent.id,
      refundedCents: refunded,
      chargedCents: intent.amountReceivedCents,
      now,
    });
  }
  return 'refunded';
}

// ------------------------------------------------------------------ expiry (B8) and the direct check (B7)

/**
 * Cancels an unpaid card order once its time is up, unless Stripe already has the money. Any
 * reason but `payment-expired` cancels at once. F12.5 (§9.4): `dish-off-menu` is a hide's
 * cancellation; `extra` names the hidden dishes and who hid them (kept on the `expired` event),
 * and the customer is emailed which dishes left the menu.
 */
export async function expireUnpaidOrder(
  orderId: string,
  now = new Date(),
  reason:
    | 'payment-expired'
    | 'account-deleted'
    | 'account-banned'
    | 'dish-off-menu' = 'payment-expired',
  extra?: { dishIds: string[]; by: string | null },
): Promise<'none' | 'notYet' | 'expired' | 'paid' | 'wait'> {
  const order = await runAsSystem('expiry', (ctx) => findOrderForPayment(ctx, orderId));
  if (!order || order.status !== 'PENDING_PAYMENT') return 'none';
  const deadline = reason === 'payment-expired' ? order.expiresAt : null;
  const gateway = paymentGateway();
  const due = { status: order.status, expiresAt: deadline };
  if (decideExpiry(due, now, null) === 'notYet') return 'notYet';

  const intent =
    order.stripePaymentIntentId && gateway
      ? await gateway.cancelIntent(order.stripePaymentIntentId)
      : null;
  const decision = decideExpiry(due, now, intent);
  if (decision === 'paid' && intent) {
    await applyIntent(intent, { source: 'expiry', now });
    return 'paid';
  }
  if (decision !== 'expire') return decision === 'wait' ? 'wait' : 'none';

  const released: OrderEffect[] = [];
  const outcome = await runAsSystem('expiry', async (ctx) => {
    const locked = await lockOrder(ctx, orderId);
    if (!locked || locked.status !== 'PENDING_PAYMENT') return 'none';
    await updateOrder(ctx, orderId, locked.version, {
      status: 'CANCELLED',
      cancelReason: reason,
      cancelledAt: now,
    });
    released.push(...(await releaseCode(ctx, orderId)));
    await addEvent(ctx, {
      orderId,
      type: 'expired',
      fromStatus: 'PENDING_PAYMENT',
      toStatus: 'CANCELLED',
      data: {
        actor: reason === 'payment-expired' ? 'expiry-job' : 'system',
        reason,
        ...(extra && { dishIds: extra.dishIds, by: extra.by }),
      },
    });
    // CP2: a hide's cancellation is the system's, on behalf of the staff member who hid the dish.
    if (reason === 'dish-off-menu') {
      await audit(ctx, {
        action: 'order.cancelled',
        targetType: 'order',
        targetId: orderId,
        data: { reason, by: extra?.by ?? null, dishIds: extra?.dishIds ?? [] },
      });
    }
    return 'expired' as const;
  });
  if (outcome === 'expired') {
    const told: OrderEffect[] =
      reason === 'dish-off-menu'
        ? [{ kind: 'email', orderId, email: 'cancelled', change: 'cancelled' }]
        : [];
    await runEffects([published(orderId, now, 'PENDING_PAYMENT'), ...released, ...told]);
  }
  return outcome;
}

/** Catches unpaid orders whose expiry job was lost (every 5 minutes, B8). */
export async function sweepUnpaidOrders(now = new Date()) {
  const due = await runAsSystem('expiry sweep', (ctx) =>
    findDueUnpaid(ctx, new Date(now.getTime() - 60_000), 50),
  );
  return due.reduce<Promise<number>>(async (count, { id }) => {
    const done = await count;
    try {
      return (await expireUnpaidOrder(id, now)) === 'expired' ? done + 1 : done;
    } catch (error) {
      logger.warn({ err: error, orderId: id }, 'could not expire an unpaid order');
      return done;
    }
  }, Promise.resolve(0));
}

/** How long the refund job has before the sweep steps in. */
const REFUND_JOB_GRACE_MS = 5 * 60_000;

/**
 * Every 5 minutes: refunds Foodz decided on (cancellation, late payment, mismatch) whose job
 * was never queued or never finished. processAutoRefund reads Stripe first and uses the same
 * idempotency key as the job, so whichever runs second refunds nothing more.
 */
export async function sweepAutoRefunds(now = new Date()) {
  const due = await runAsSystem('refund sweep', (ctx) =>
    findUnsettledRefunds(ctx, new Date(now.getTime() - REFUND_JOB_GRACE_MS), 50),
  );
  return due.reduce<Promise<number>>(async (count, { id }) => {
    const done = await count;
    try {
      if ((await processAutoRefund(id, now)) !== 'refunded') return done;
      logger.warn({ orderId: id }, 'refund sweep settled a refund its job had not');
      return done + 1;
    } catch (error) {
      logger.error(
        { err: error, orderId: id, alert: 'order-refund-sweep' },
        'refund sweep could not refund an order',
      );
      return done;
    }
  }, Promise.resolve(0));
}

const CHECK_SPACING_MS = 2_000;
const CHECK_AFTER_MS = 5_000;

async function mayCheck(orderId: string) {
  try {
    await waitUntilReady();
    return (await redis.set(`order:check:${orderId}`, '1', 'PX', CHECK_SPACING_MS, 'NX')) === 'OK';
  } catch {
    return true;
  }
}

/**
 * B7: asks Stripe about a waiting card order, so the order page reaches the right state without
 * the webhook. Asked once the browser reports the payment confirmed, or 5 seconds after the
 * order was made, at most every 2 seconds per order. Stripe being unreachable changes nothing.
 */
export async function checkWithStripe(
  orderId: string,
  options: { confirmed: boolean; now?: Date },
) {
  const now = options.now ?? new Date();
  const order = await runAsSystem('payment check', (ctx) => findOrderForPayment(ctx, orderId));
  if (!order || order.status !== 'PENDING_PAYMENT') return;
  try {
    if (order.expiresAt && order.expiresAt.getTime() <= now.getTime()) {
      await expireUnpaidOrder(orderId, now);
      return;
    }
    const gateway = paymentGateway();
    if (!gateway || !order.stripePaymentIntentId) return;
    const oldEnough = now.getTime() - order.createdAt.getTime() >= CHECK_AFTER_MS;
    if (!options.confirmed && !oldEnough) return;
    if (!(await mayCheck(orderId))) return;
    await applyIntent(await gateway.retrieveIntent(order.stripePaymentIntentId), {
      source: 'check',
      now,
    });
  } catch (error) {
    logger.warn({ err: error, orderId }, 'could not check a payment with Stripe');
  }
}
