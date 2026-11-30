import 'server-only';
import { sweepAutoRefunds } from '@/server/modules/orders/payment-sync';
import { sweepCaseRefunds } from '@/server/modules/support/refunds';
import { inngest } from '../client';

/** Every 5 minutes, makes the automatic refunds whose own refund job was lost or failed. */
export const orderRefundSweep = inngest.createFunction(
  { id: 'sweep-auto-refunds', triggers: [{ cron: '*/5 * * * *' }], retries: 1 },
  async ({ step }) => {
    const automatic = await step.run('refund what was decided', () => sweepAutoRefunds());
    // F10 (M3.1): support's card refunds whose job was lost or Stripe hasn't settled.
    const cases = await step.run('settle support refunds', () => sweepCaseRefunds());
    return { automatic, cases };
  },
);
