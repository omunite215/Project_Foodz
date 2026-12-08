import 'server-only';
import { runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { auditOnce } from '@/server/modules/audit/service';
import { applyRefund } from '@/server/modules/orders/payment-sync';
import { recordWebhookEvent } from '@/server/modules/payments/service';
import type { WebhookOutcome } from '@/server/modules/payments/schema';
import { PaymentProviderError, paymentGateway, type RefundRecord } from '@/server/payments/stripe';
import { runSupportEffects, type SupportEffect } from './effects';
import * as repo from './repo';

/*
 * Card refunds for support decisions, exactly once (contract §2.4, M3, M4). A decision writes a
 * PENDING refund row in its own transaction; this job makes the refund at Stripe with the row's
 * key and our metadata, and settles the row from Stripe's answer. Before creating it looks for a
 * refund carrying the row's id, so a retry after Stripe's 24-hour key window can't refund twice.
 * Refund events from the webhook and the 5-minute sweep settle rows the same way.
 */

const SWEEP_GRACE_MS = 5 * 60_000;

type Settled = repo.Outcome & {
  status?: string;
  previous?: string;
  caseId?: string | null;
  orderId?: string;
  cents?: number;
};

async function settle(
  rowId: string,
  refund: { id: string | null; status: string; failureCode: string | null },
  event?: { id: string; type: string },
): Promise<Settled | null> {
  return runAsSystem('case refund', async (ctx) => {
    if (event && !(await recordWebhookEvent(ctx, event.id, event.type))) return null;
    return repo.settleRefundPayment(ctx, {
      id: rowId,
      stripeRefundId: refund.id,
      status: refund.status,
      failureCode: refund.failureCode,
    });
  });
}

/** After a row moved: the order's refunded total from Stripe, pings, and the alert on failure. */
async function afterSettled(
  row: NonNullable<Awaited<ReturnType<typeof repo.findRefundPayment>>>,
  settled: Settled,
) {
  if (settled.outcome !== 'settled') return;
  const paymentIntentId = row.order.stripePaymentIntentId;
  const gateway = paymentGateway();
  if (paymentIntentId && gateway && settled.status !== 'PENDING') {
    try {
      const intent = await gateway.retrieveIntent(paymentIntentId);
      await applyRefund({
        paymentIntentId,
        refundedCents: intent.refundedCents,
        chargedCents: intent.amountReceivedCents,
        authoritative: true,
      });
    } catch (error) {
      logger.warn(
        { err: error, orderId: row.orderId },
        'could not read the refunded total after a case refund',
      );
    }
  }
  if (settled.status === 'FAILED') {
    logger.error(
      {
        alert: 'support-refund-failed',
        caseId: row.caseId,
        orderId: row.orderId,
        amountCents: row.amountCents,
      },
      'a card refund for a support case failed',
    );
  }
  const effects: SupportEffect[] = [];
  if (row.caseId) {
    const notice = await runAsSystem('case refund', (ctx) =>
      repo.findCaseNotice(ctx, row.caseId ?? ''),
    );
    if (notice) {
      effects.push({
        kind: 'announce',
        ping: {
          caseId: notice.id,
          kind: notice.kind,
          urgent: notice.urgent,
          pool: notice.pool,
          orderId: notice.orderId,
        },
      });
    }
  }
  await runSupportEffects(effects);
}

/** The `refund-case` job: one refund at Stripe for one PENDING row. */
export async function processCaseRefund(refundPaymentId: string): Promise<'settled' | 'none'> {
  const row = await runAsSystem('case refund', (ctx) =>
    repo.findRefundPayment(ctx, refundPaymentId),
  );
  if (!row || row.status !== 'PENDING') return 'none';
  const paymentIntentId = row.order.stripePaymentIntentId;
  const gateway = paymentGateway();
  if (!paymentIntentId || !gateway) {
    logger.error(
      { refundPaymentId, alert: 'support-refund-no-gateway' },
      'a case refund has no card payment to refund',
    );
    return 'none';
  }
  const ours = (await gateway.listRefunds(paymentIntentId)).find(
    (refund) => refund.refundPaymentId === row.id,
  );
  let refund: RefundRecord | null = ours ?? null;
  if (!refund) {
    try {
      refund = await gateway.refund({
        paymentIntentId,
        amountCents: row.amountCents,
        reason: row.kind === 'case' ? 'support-case' : (row.order.autoRefundReason ?? 'retry'),
        orderId: row.orderId,
        idempotencyKey: row.idempotencyKey,
        metadata: { ...(row.caseId && { caseId: row.caseId }), refundPaymentId: row.id },
      });
    } catch (error) {
      // Stripe refused it (disputed, already refunded, too much): no retry helps. Outages retry.
      if (error instanceof PaymentProviderError && error.kind === 'invalid') {
        const settled = await settle(row.id, {
          id: null,
          status: 'failed',
          failureCode: 'refused',
        });
        if (settled) await afterSettled(row, settled);
        return 'settled';
      }
      throw error;
    }
  }
  const settled = await settle(row.id, {
    id: refund.id,
    status: refund.status,
    failureCode: refund.failureCode ?? null,
  });
  await runAsSystem('case refund', (ctx) =>
    auditOnce(
      ctx,
      {
        action: 'order.refund-issued',
        targetType: 'order',
        targetId: row.orderId,
        data: {
          amountCents: row.amountCents,
          reason: row.kind === 'case' ? 'support-case' : 'auto-retry',
          caseId: row.caseId,
          status: refund.status,
          refundId: refund.id,
        },
      },
      'refundId',
    ),
  );
  if (settled) await afterSettled(row, settled);
  return 'settled';
}

/**
 * A refund object from the webhook (`refund.created`, `refund.updated`, `refund.failed`,
 * `charge.refund.updated`): settles our row by Stripe id or metadata. Refunds without our
 * metadata change nothing here; they count through `charge.refunded` (M4.3).
 */
export async function applyRefundObject(
  refund: {
    id: string;
    status: string;
    refundPaymentId: string | null;
    failureCode: string | null;
    /** The refund's PaymentIntent: it must be the order's before anything is settled. */
    paymentIntentId: string | null;
  },
  event?: { id: string; type: string },
): Promise<WebhookOutcome> {
  const row = await runAsSystem('case refund event', async (ctx) =>
    refund.refundPaymentId
      ? repo.findRefundPayment(ctx, refund.refundPaymentId)
      : repo.findRefundPaymentByStripeId(ctx, refund.id),
  );
  if (!row) return 'unknown-order';
  // Gate S6: a refund named after one of our rows by hand (metadata) can't settle another order's row.
  if (!refund.paymentIntentId || refund.paymentIntentId !== row.order.stripePaymentIntentId) {
    logger.warn(
      { refundPaymentId: row.id, orderId: row.orderId, alert: 'support-refund-mismatch' },
      "a refund event named a refund row of another order's payment",
    );
    return 'unknown-order';
  }
  const settled = await settle(
    row.id,
    { id: refund.id, status: refund.status, failureCode: refund.failureCode },
    event,
  );
  if (!settled) return 'duplicate';
  await afterSettled(row, settled);
  return settled.outcome === 'settled' ? 'applied' : 'unchanged';
}

/** Every 5 minutes: PENDING rows whose job was lost, or Stripe hasn't settled yet. */
export async function sweepCaseRefunds(now = new Date()): Promise<number> {
  const due = await runAsSystem('case refund sweep', (ctx) =>
    repo.findPendingRefundPayments(ctx, new Date(now.getTime() - SWEEP_GRACE_MS), 50),
  );
  return due.reduce<Promise<number>>(async (count, { id }) => {
    const done = await count;
    try {
      const row = await runAsSystem('case refund sweep', (ctx) => repo.findRefundPayment(ctx, id));
      const gateway = paymentGateway();
      if (row?.stripeRefundId && gateway) {
        const refund = await gateway.retrieveRefund(row.stripeRefundId);
        if (refund) {
          const settled = await settle(row.id, {
            id: refund.id,
            status: refund.status,
            failureCode: refund.failureCode ?? null,
          });
          if (settled) await afterSettled(row, settled);
          return done + 1;
        }
      }
      return (await processCaseRefund(id)) === 'settled' ? done + 1 : done;
    } catch (error) {
      logger.error(
        { err: error, refundPaymentId: id, alert: 'support-refund-sweep' },
        'refund sweep could not settle a case refund',
      );
      return done;
    }
  }, Promise.resolve(0));
}
