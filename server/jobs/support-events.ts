import 'server-only';
import { eventType } from 'inngest';
import { z } from 'zod';

/*
 * F10's domain events (contract §12). Payloads carry ids, kinds and instants only: never a
 * message, a name, a code or an amount. The jobs read what they need themselves.
 */

const instant = z.iso.datetime();

/** A case was filed: the received email, the demo bot for demo cases. */
export const supportCaseFiled = eventType('support.case-filed', {
  schema: z
    .object({
      caseId: z.uuid(),
      kind: z.enum(['REFUND', 'ORDER_HELP', 'ABOUT_COURIER', 'FROM_COURIER']),
      urgent: z.boolean(),
      pool: z.enum(['REAL', 'DEMO']),
      at: instant,
    })
    .strict(),
});

/** A refund to make at Stripe, exactly once (M3). */
export const supportRefundRequested = eventType('support.refund-requested', {
  schema: z.object({ refundPaymentId: z.uuid(), orderId: z.uuid() }).strict(),
});

/** Staff asked the customer: the 24-hour reminder and the 48-hour close (S3.4, A74.4). */
export const supportInfoRequested = eventType('support.info-requested', {
  schema: z.object({ caseId: z.uuid(), askedAt: instant }).strict(),
});

/** A warning to show the courier once it may be seen (P69.2). */
export const supportWarningCreated = eventType('support.warning-created', {
  schema: z.object({ warningId: z.uuid(), visibleAt: instant }).strict(),
});

export const SUPPORT_EMAIL_KINDS = [
  'received',
  'more-info',
  'reminder',
  'decided',
  'credit-instead',
] as const;
export type SupportEmailKind = (typeof SUPPORT_EMAIL_KINDS)[number];

/** One customer email per case and change (Q5.1). */
export const supportEmailRequested = eventType('support.email-requested', {
  schema: z.object({ caseId: z.uuid(), kind: z.enum(SUPPORT_EMAIL_KINDS) }).strict(),
});
