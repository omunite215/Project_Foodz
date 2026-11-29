import 'server-only';
import {
  afterSessionsEnded,
  expiryRun,
  pendingCapRun,
  planEndEffects,
  runBanEffects,
  startAfterDelivery,
  sweepBans,
  type TimerSteps,
} from '@/server/modules/users/effects';
import { sendAccountEmail } from '@/server/modules/users/emails';
import { inngest } from '../client';
import { deliveryAssignmentEnded } from '../dispatch-events';
import {
  userBanned,
  userBanPending,
  userBanScheduled,
  userEmailRequested,
  userSessionsEnded,
  userUnbanned,
} from '../user-events';

/*
 * F11's durable jobs (contract §19). Sleeps live in Inngest; each step is idempotent, the event
 * id drops a repeat, and the sweep catches a lost event.
 */

/** Inngest's steps as the timers use them. */
const timers = (step: {
  sleepUntil: (id: string, at: Date) => Promise<unknown>;
  sleep: (id: string, ms: number) => Promise<unknown>;
  run: (id: string, work: () => Promise<string>) => Promise<string>;
}): TimerSteps => ({
  sleepUntil: (id, at) => step.sleepUntil(id, at),
  sleep: (id, ms) => step.sleep(id, ms),
  run: (id, work) => step.run(id, work),
});

/** §2.5: one step per effect, in the table's order; a failed one alerts and the rest go on. */
export const banEffects = inngest.createFunction(
  {
    id: 'ban-effects',
    triggers: [userBanned],
    concurrency: { key: 'event.data.banId', limit: 1 },
    retries: 5,
  },
  async ({ event, step }) =>
    runBanEffects(
      { plan: (id, work) => step.run(id, work), run: (id, work) => step.run(id, work) },
      event.data.banId,
      'start',
    ),
);

/** K3: the courier's delivery ended, so the ban that waited for it starts. */
export const banPendingStart = inngest.createFunction(
  { id: 'ban-pending-start', triggers: [deliveryAssignmentEnded], retries: 4 },
  async ({ event, step }) =>
    step.run('start', () => startAfterDelivery(event.data.deliveryId, event.data.how)),
);

/** A91.4: the cap, if the delivery hasn't ended by then. */
export const banPendingCap = inngest.createFunction(
  {
    id: 'ban-pending-cap',
    triggers: [userBanPending],
    idempotency: 'event.data.banId',
    retries: 4,
  },
  async ({ event, step }) => pendingCapRun(timers(step), event.data),
);

/** K4.1: one sleeper per end date; a moved end leaves the old one with nothing to do. */
export const banExpiry = inngest.createFunction(
  { id: 'ban-expiry', triggers: [userBanScheduled], retries: 4 },
  async ({ event, step }) => expiryRun(timers(step), event.data),
);

/** §3.6: what an end gives back, exactly once. */
export const banEndEffects = inngest.createFunction(
  {
    id: 'ban-end-effects',
    triggers: [userUnbanned],
    concurrency: { key: 'event.data.banId', limit: 1 },
    retries: 5,
  },
  async ({ event, step }) => {
    const planned = await step.run('plan', () =>
      planEndEffects(event.data.banId, event.data.how, event.data.wasActive),
    );
    if (planned === 0) return 0;
    return runBanEffects(
      { plan: (id, work) => step.run(id, work), run: (id, work) => step.run(id, work) },
      event.data.banId,
      'end',
    );
  },
);

/** §3.5: every minute; does its work when the last run is old enough. */
export const banSweep = inngest.createFunction(
  { id: 'ban-sweep', triggers: [{ cron: '* * * * *' }], retries: 1 },
  async ({ step }) => step.run('sweep', () => sweepBans()),
);

export const userSessionsEndedJob = inngest.createFunction(
  { id: 'user-sessions-ended', triggers: [userSessionsEnded], retries: 3 },
  async ({ event, step }) => step.run('cut', () => afterSessionsEnded(event.data)),
);

export const userEmail = inngest.createFunction(
  { id: 'user-email', triggers: [userEmailRequested], retries: 4 },
  async ({ event, step }) => step.run('send', () => sendAccountEmail(event.data)),
);
