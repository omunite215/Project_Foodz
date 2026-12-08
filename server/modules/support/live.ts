import 'server-only';
import { channels } from '@/lib/realtime/channels';
import { runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { publish } from '@/server/realtime/pusher';
import { storeClock } from './clock';
import { findChangedCases, findMoneyBeforeDispute, findRestartedClocks, setDue } from './repo';
import { addOpenMinutes } from './rules';

/*
 * Realtime for F10 (Q4.2): text-free pings after a commit. The queue and badge listen on the
 * support channel of the case's pool, the order page on its own channel, the courier on his.
 * Nothing here imports the order lifecycle, so F5 can call it after any order change.
 */

export interface CasePing {
  caseId: string;
  kind: string;
  urgent: boolean;
  pool: string;
  orderId?: string | null;
  partnerId?: string | null;
  /** The case is one the customer reads (refund, order help). */
  customerVisible?: boolean;
}

export async function announceCase(ping: CasePing): Promise<void> {
  const at = new Date().toISOString();
  try {
    await Promise.all([
      publish(ping.pool === 'DEMO' ? channels.supportDemo : channels.support, 'support.changed', {
        caseId: ping.caseId,
        kind: ping.kind,
        urgent: ping.urgent,
        at,
      }),
      ...(ping.orderId && ping.customerVisible !== false
        ? [publish(channels.order(ping.orderId), 'help.changed', { at })]
        : []),
      ...(ping.partnerId && ping.kind === 'FROM_COURIER'
        ? [publish(channels.partner(ping.partnerId), 'report.changed', { at })]
        : []),
    ]);
  } catch (error) {
    // A lost ping only delays a repaint: the screens refetch on focus and every minute.
    logger.warn({ err: error, caseId: ping.caseId }, 'support ping failed');
  }
}

/**
 * Cases the database moved on its own (the order moved on, a dispute opened or closed): called
 * after F5 publishes an order change, so the queue and the help card hear within 2 seconds.
 */
export async function announceCaseChangesForOrder(orderId: string, since: Date): Promise<void> {
  try {
    const changed = await runAsSystem('support pings', (ctx) =>
      findChangedCases(ctx, orderId, new Date(since.getTime() - 5_000)),
    );
    await Promise.all(
      changed.map((row) =>
        announceCase({
          caseId: row.id,
          kind: row.kind,
          urgent: row.urgent,
          pool: row.pool,
          orderId,
          partnerId: row.partnerId,
          customerVisible: row.kind === 'REFUND' || row.kind === 'ORDER_HELP',
        }),
      ),
    );
  } catch (error) {
    logger.warn({ err: error, orderId }, 'support pings for an order change failed');
  }
}

/**
 * M8.2: a won dispute brings the held requests back with a fresh clock. The database restarts it
 * in wall time; this redoes it in open time after the commit. A clock that moved again since is
 * left alone (the database matches the start it was given).
 */
export async function restartDisputeClocks(orderId: string): Promise<void> {
  try {
    const rows = await runAsSystem('dispute clocks', (ctx) => findRestartedClocks(ctx, orderId));
    const dues = await Promise.all(
      rows.map(async (row) => {
        const clock = await storeClock(row.clockStartedAt);
        return {
          id: row.id,
          startedAt: row.clockStartedAt,
          dueAt: addOpenMinutes(row.clockStartedAt, row.dueMinutes, clock.ranges),
        };
      }),
    );
    await runAsSystem('dispute clocks', (ctx) =>
      dues.reduce<Promise<void>>(
        (previous, due) => previous.then(() => setDue(ctx, due.id, due.dueAt, due.startedAt)),
        Promise.resolve(),
      ),
    );
  } catch (error) {
    // The wall-clock due time stays; staff still see the case in the queue.
    logger.warn({ err: error, orderId }, 'could not redo a won dispute clock in open time');
  }
}

/**
 * M8.3: a dispute opened on an order Foodz already refunded or credited through support. Staff
 * are alerted with the amount, so they can answer the bank in Stripe's dashboard.
 */
export async function alertDisputeAfterMoney(orderId: string): Promise<void> {
  try {
    const money = await runAsSystem('dispute alert', (ctx) => findMoneyBeforeDispute(ctx, orderId));
    if (money.cents > 0) {
      logger.error(
        { alert: 'support-dispute-after-refund', orderId, cents: money.cents },
        'a dispute opened after a support refund or credit',
      );
    }
  } catch (error) {
    logger.warn({ err: error, orderId }, 'could not check support money before a dispute');
  }
}
