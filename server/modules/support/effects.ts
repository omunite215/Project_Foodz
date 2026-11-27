import 'server-only';
import { inngest } from '@/server/jobs/client';
import {
  type SupportEmailKind,
  supportCaseFiled,
  supportEmailRequested,
  supportInfoRequested,
  supportRefundRequested,
  supportWarningCreated,
} from '@/server/jobs/support-events';
import { logger } from '@/server/logger';
import {
  announceNotification,
  notify,
  type SavedNotification,
} from '@/server/modules/notifications/service';
import type { NotifyInput } from '@/server/modules/notifications/schema';
import { announceCase, type CasePing } from './live';

/*
 * What happens after an F10 change commits (Q3.2): pings, notices saved with the change, emails,
 * the Stripe refund job, the no-reply clock, the warning release. Each is best effort and keyed,
 * so a repeat does nothing; a failure is logged and never undoes the change. The refund sweep
 * and the nightly job catch what a lost event leaves behind.
 */

export type SupportEffect =
  | { kind: 'announce'; ping: CasePing }
  | { kind: 'saved-notice'; saved: SavedNotification }
  | { kind: 'notify'; input: NotifyInput }
  | { kind: 'filed'; caseId: string; caseKind: CasePing['kind']; urgent: boolean; pool: string }
  | { kind: 'email'; caseId: string; email: SupportEmailKind; change: string }
  | { kind: 'refund'; refundPaymentId: string; orderId: string }
  | { kind: 'info'; caseId: string; askedAt: string }
  | { kind: 'warning'; warningId: string; visibleAt: string };

const CASE_KINDS = ['REFUND', 'ORDER_HELP', 'ABOUT_COURIER', 'FROM_COURIER'] as const;
const caseKindOf = (kind: string) => CASE_KINDS.find((value) => value === kind) ?? 'REFUND';

async function runOne(effect: SupportEffect) {
  switch (effect.kind) {
    case 'announce':
      await announceCase(effect.ping);
      return;
    case 'saved-notice':
      await announceNotification(effect.saved);
      return;
    case 'notify':
      await notify(effect.input);
      return;
    case 'filed':
      await inngest.send(
        supportCaseFiled.create(
          {
            caseId: effect.caseId,
            kind: caseKindOf(effect.caseKind),
            urgent: effect.urgent,
            pool: effect.pool === 'DEMO' ? 'DEMO' : 'REAL',
            at: new Date().toISOString(),
          },
          { id: `support-case-filed-${effect.caseId}` },
        ),
      );
      return;
    case 'email':
      await inngest.send(
        supportEmailRequested.create(
          { caseId: effect.caseId, kind: effect.email },
          { id: `support-email-${effect.caseId}-${effect.email}-${effect.change}` },
        ),
      );
      return;
    case 'refund':
      await inngest.send(
        supportRefundRequested.create(
          { refundPaymentId: effect.refundPaymentId, orderId: effect.orderId },
          { id: `support-refund-${effect.refundPaymentId}` },
        ),
      );
      return;
    case 'info':
      await inngest.send(
        supportInfoRequested.create(
          { caseId: effect.caseId, askedAt: effect.askedAt },
          { id: `support-info-${effect.caseId}-${Date.parse(effect.askedAt)}` },
        ),
      );
      return;
    case 'warning':
      await inngest.send(
        supportWarningCreated.create(
          { warningId: effect.warningId, visibleAt: effect.visibleAt },
          { id: `support-warning-${effect.warningId}` },
        ),
      );
      return;
    default:
      return;
  }
}

/** One after another, in the order given. */
export async function runSupportEffects(effects: readonly SupportEffect[]): Promise<void> {
  await effects.reduce(
    (previous, effect) =>
      previous.then(() =>
        runOne(effect).catch((error: unknown) => {
          const alert = effect.kind === 'refund' ? 'support-refund-not-queued' : undefined;
          logger.error(
            { err: error, effect: effect.kind, ...(alert && { alert }) },
            'support follow-up failed',
          );
        }),
      ),
    Promise.resolve(),
  );
}
