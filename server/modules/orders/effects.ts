import 'server-only';
import { runAsSystem } from '@/server/db/context';
import {
  inngest,
  orderEmailRequested,
  orderPaymentStarted,
  orderRefundRequested,
} from '@/server/jobs/client';
import { orderDelivered, orderDeliveredId } from '@/server/jobs/earnings-events';
import { channels } from '@/lib/realtime/channels';
import { logger } from '@/server/logger';
import { expireCatalog } from '@/server/modules/menu/cache';
import { publish } from '@/server/realtime/pusher';
import { notify } from '@/server/modules/notifications/service';
import { keepSavedCard } from '@/server/modules/payments/service';
import { recordCardFingerprint } from '@/server/modules/users/fingerprints';
import { sendEmail } from '@/server/notifications/email';
import { paymentGateway } from '@/server/payments/stripe';
import { redis, waitUntilReady } from '@/server/redis';
import { takeAttempts } from '@/server/security/rate-limit';
import type { OrderStatus } from '@/server/db/enums';
import { type OrderEmailKind, orderNotice, renderOrderEmail } from './emails';
import { publishOrderChange } from './live';
import { claimOrderNotice, orderNoticeMeta, sendOrderNotice } from './notices';
import { findOrderDeliveredAt, findOrderEmailRecipient } from './repo';
import { loadOrderViewAsSystem } from './views';

/*
 * What happens after an order change is committed: emails, refunds, cancelling a payment at
 * Stripe, keeping a saved card, counting a decline. Only the transaction that made the change
 * returns these, so each happens once per change (B6, B17). Each is best effort: a failure is
 * logged and never undoes the change. Emails and refunds go through jobs with retries, keyed
 * so a repeat does nothing.
 */

export type OrderEffect =
  | {
      kind: 'email';
      orderId: string;
      email: OrderEmailKind;
      /** Makes the job's event id: one email per order and change. */
      change: string;
      refundCents?: number;
      at?: string;
    }
  | { kind: 'refund'; orderId: string }
  | { kind: 'cancelIntent'; paymentIntentId: string }
  | { kind: 'keepCard'; customerId: string; paymentMethodId: string; fingerprint: string | null }
  /** F11 A98.2: a live-mode card that paid, for the shared-card flag. */
  | { kind: 'cardFingerprint'; userId: string; fingerprint: string }
  | { kind: 'decline'; userId: string; paymentIntentId: string }
  | { kind: 'expiry'; orderId: string; expiresAt: string }
  /** Realtime: the order's status or payment changed (F5 contract 5). */
  | { kind: 'publish'; orderId: string; at: string; fromStatus?: OrderStatus | null }
  /** The customer's On its way or Delivered notice (F5 S6.1), once per order. */
  | { kind: 'notice'; orderId: string; step: 'picked-up' | 'delivered' }
  /**
   * F12 (§13.6): a code took its last use, or a give-back opened a used-up one again: the
   * storefront's banners and offers follow at once, and the coupon screens hear it.
   */
  | { kind: 'couponBoundary'; couponId: string; usedUp: boolean }
  /** F12 (§8.3): a staff cancel gave a code back; the storefront reads it again at once. */
  | { kind: 'catalog' };

const networkKey = (paymentIntentId: string) => `payment:network:${paymentIntentId}`;

/** Remembers the network a card payment came from, so its decline counts there too (B11). */
export async function rememberPaymentNetwork(paymentIntentId: string, ip: string) {
  try {
    await waitUntilReady();
    await redis.set(networkKey(paymentIntentId), ip, 'EX', 2 * 60 * 60);
  } catch (error) {
    logger.warn({ err: error }, 'could not remember the payment network');
  }
}

async function networkOf(paymentIntentId: string) {
  try {
    await waitUntilReady();
    return await redis.get(networkKey(paymentIntentId));
  } catch {
    return null;
  }
}

async function runEffect(effect: OrderEffect) {
  switch (effect.kind) {
    case 'catalog':
      await expireCatalog('anywhere');
      return;
    case 'couponBoundary':
      await expireCatalog('anywhere');
      await publish(channels.coupons, 'coupons.changed', {
        id: effect.couponId,
        kind: effect.usedUp ? 'used-up' : 'saved',
        version: 0,
        at: new Date().toISOString(),
      });
      return;
    case 'email': {
      const loaded = await loadOrderViewAsSystem(effect.orderId);
      const cancelled = effect.email === 'cancelled';
      // A cancellation notifies once per order, however many times its effect runs.
      if (loaded && (!cancelled || (await claimOrderNotice(effect.orderId, 'cancelled')))) {
        const notice = orderNotice(effect.email, loaded.view, effect.refundCents);
        await notify({
          userId: loaded.userId,
          type: `order.${effect.email}`,
          title: notice.title,
          body: notice.body,
          link: `/orders/${effect.orderId}`,
          ...(cancelled && { order: orderNoticeMeta(loaded.view, 'cancelled') }),
        });
      }
      await inngest.send(
        orderEmailRequested.create(
          {
            orderId: effect.orderId,
            kind: effect.email,
            ...(effect.refundCents !== undefined && { refundCents: effect.refundCents }),
            ...(effect.at && { at: effect.at }),
          },
          { id: `order-email-${effect.orderId}-${effect.change}` },
        ),
      );
      return;
    }
    case 'refund':
      await inngest.send(
        orderRefundRequested.create(
          { orderId: effect.orderId },
          { id: `order-refund-${effect.orderId}` },
        ),
      );
      return;
    case 'cancelIntent': {
      // A declined attempt is over (U2): the same payment can't be tried again.
      await paymentGateway()?.cancelIntent(effect.paymentIntentId);
      return;
    }
    case 'keepCard':
      await keepSavedCard(effect);
      return;
    case 'cardFingerprint':
      await recordCardFingerprint(effect.userId, effect.fingerprint, 'payment');
      return;
    case 'decline': {
      const network = await networkOf(effect.paymentIntentId);
      await takeAttempts([
        { policy: 'payment.decline.user', key: `user:${effect.userId}` },
        ...(network ? [{ policy: 'payment.decline.ip' as const, key: `ip:${network}` }] : []),
      ]).catch(() => {
        // Already over the limit: card payment is paused, which is the point.
      });
      return;
    }
    case 'expiry':
      await inngest.send(
        orderPaymentStarted.create(
          { orderId: effect.orderId, expiresAt: effect.expiresAt },
          { id: `order-expiry-${effect.orderId}` },
        ),
      );
      return;
    case 'publish':
      await publishOrderChange(effect);
      return;
    case 'notice':
      await sendOrderNotice(effect.orderId, effect.step);
      // F9 (V6): every delivered path passes here once; the rating reminder starts its wait.
      if (effect.step === 'delivered') {
        // Keyed by the delivery, not the order alone (V6.1): see `orderDelivered`.
        const now = new Date();
        const deliveredAt = (await deliveredAtOf(effect.orderId)) ?? now;
        await inngest.send(
          orderDelivered.create(
            {
              orderId: effect.orderId,
              deliveredAt: deliveredAt.toISOString(),
              at: now.toISOString(),
            },
            { id: orderDeliveredId(effect.orderId, deliveredAt) },
          ),
        );
      }
      return;
    default:
      return;
  }
}

/** The order's own delivered time, for the reminder's key and its 60 minutes. */
async function deliveredAtOf(orderId: string): Promise<Date | null> {
  return runAsSystem('delivered at', (ctx) => findOrderDeliveredAt(ctx, orderId));
}

/** One after another, in the order given. */
export async function runEffects(effects: readonly OrderEffect[]) {
  await effects.reduce(
    (previous, effect) =>
      previous.then(() =>
        runEffect(effect).catch((error: unknown) => {
          if (effect.kind === 'refund') {
            // Money is held for an order that isn't coming until the refund sweep catches it.
            logger.error(
              { err: error, orderId: effect.orderId, alert: 'order-refund-not-queued' },
              'refund not queued; the refund sweep will make it',
            );
            return;
          }
          logger.error({ err: error, effect: effect.kind }, 'order follow-up failed');
        }),
      ),
    Promise.resolve(),
  );
}

// ------------------------------------------------------------------ the email job

/** Run by the background job: renders and sends one order email. */
export async function deliverOrderEmail(input: {
  orderId: string;
  kind: OrderEmailKind;
  refundCents?: number;
  at?: string;
}): Promise<'sent' | 'skipped'> {
  // In turn: the view alone reads in two transactions at once.
  const loaded = await loadOrderViewAsSystem(input.orderId);
  const recipient = await runAsSystem('order email', (ctx) =>
    findOrderEmailRecipient(ctx, input.orderId),
  );
  const user = recipient?.user;
  if (!loaded || !user || user.deletedAt || user.banned) return 'skipped';
  await sendEmail(
    renderOrderEmail(input.kind, loaded.view, {
      to: user.email,
      siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3456',
      ...(input.refundCents !== undefined && {
        refund: { amountCents: input.refundCents, at: input.at ?? new Date().toISOString() },
      }),
    }),
  );
  return 'sent';
}
