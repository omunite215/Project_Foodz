import 'server-only';
import {
  closeNoReply,
  deleteOrphanUploads,
  demoBotAnswer,
  issueLeftover,
  photoRetention,
  releaseWarning,
  remindNoReply,
  sendSupportEmail,
  supportNightly,
} from '@/server/modules/support/background';
import { processCaseRefund } from '@/server/modules/support/refunds';
import { supportTimings } from '@/server/modules/support/rules';
import { inngest } from '../client';
import { orderDelivered } from '../earnings-events';
import {
  supportCaseFiled,
  supportEmailRequested,
  supportInfoRequested,
  supportRefundRequested,
  supportWarningCreated,
} from '../support-events';

/*
 * F10's durable jobs (contract §12). Sleeps live in Inngest, never in app memory; each step is
 * idempotent and keyed by its event, and the sweep and the nightly job catch lost events.
 */

/** M3: one Stripe refund per refund row, serialized per order. */
export const refundCase = inngest.createFunction(
  {
    id: 'refund-case',
    triggers: [supportRefundRequested],
    idempotency: 'event.data.refundPaymentId',
    concurrency: { key: 'event.data.orderId', limit: 1 },
    retries: 6,
  },
  async ({ event, step }) =>
    step.run('refund', () => processCaseRefund(event.data.refundPaymentId)),
);

/** S3.4, A74.4: a reminder at 24 hours, closed at 48, unless she replied. */
export const helpNoReply = inngest.createFunction(
  { id: 'help-no-reply', triggers: [supportInfoRequested], retries: 3 },
  async ({ event, step }) => {
    const hours = supportTimings().noReplyHours;
    const asked = Date.parse(event.data.askedAt);
    await step.sleepUntil('wait-for-reply', new Date(asked + hours * 3_600_000));
    const reminded = await step.run('remind', () =>
      remindNoReply(event.data.caseId, event.data.askedAt),
    );
    if (reminded === 'none') return 'replied';
    await step.sleepUntil('wait-before-closing', new Date(asked + 2 * hours * 3_600_000));
    return step.run('close', () => closeNoReply(event.data.caseId, event.data.askedAt));
  },
);

/** P69.2: a warning reaches the courier no sooner than 24 hours after the delivery. */
export const courierWarningRelease = inngest.createFunction(
  {
    id: 'courier-warning-release',
    triggers: [supportWarningCreated],
    idempotency: 'event.data.warningId',
    retries: 3,
  },
  async ({ event, step }) => {
    await step.sleepUntil('wait-until-visible', new Date(event.data.visibleAt));
    return step.run('release', () => releaseWarning(event.data.warningId));
  },
);

/** M6.3: leftover credit on delivery (F9's event, sent once from every delivered path). */
export const creditLeftover = inngest.createFunction(
  {
    id: 'credit-leftover',
    triggers: [orderDelivered],
    idempotency: 'event.data.orderId',
    retries: 3,
  },
  async ({ event, step }) => step.run('leftover', () => issueLeftover(event.data.orderId)),
);

export const supportEmail = inngest.createFunction(
  { id: 'support-email', triggers: [supportEmailRequested], retries: 4 },
  async ({ event, step }) =>
    step.run('send', () => sendSupportEmail(event.data.caseId, event.data.kind)),
);

/** U20: "Foodz demo support" answers a demo case after a minute. */
export const demoSupportBot = inngest.createFunction(
  {
    id: 'demo-support-bot',
    triggers: [supportCaseFiled],
    idempotency: 'event.data.caseId',
    retries: 1,
  },
  async ({ event, step }) => {
    if (event.data.pool !== 'DEMO') return 'real';
    await step.sleep('practice-wait', `${supportTimings().demoBotSeconds}s`);
    return step.run('answer', () => demoBotAnswer(event.data.caseId));
  },
);

export const supportPhotoRetention = inngest.createFunction(
  {
    id: 'support-photo-retention',
    triggers: [{ cron: 'TZ=America/New_York 45 3 * * *' }],
    retries: 1,
  },
  async ({ step }) => step.run('delete old photos', () => photoRetention()),
);

export const supportOrphanUploads = inngest.createFunction(
  {
    id: 'support-orphan-uploads',
    triggers: [{ cron: 'TZ=America/New_York 15 * * * *' }],
    retries: 1,
  },
  async ({ step }) => step.run('delete orphan photos', () => deleteOrphanUploads()),
);

export const supportNightlyJob = inngest.createFunction(
  { id: 'support-nightly', triggers: [{ cron: 'TZ=America/New_York 20 3 * * *' }], retries: 1 },
  async ({ step }) => step.run('catch up', () => supportNightly()),
);
