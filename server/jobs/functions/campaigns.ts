import 'server-only';
import { endStep, startStep, sweepCampaigns } from '@/server/modules/campaigns/schedule';
import { inngest } from '../client';
import { campaignScheduleChanged } from '../promotion-events';

/*
 * F12's jobs (contract §19). One sleeper per schedule version: it sleeps until the start, starts,
 * sleeps until the end, ends. A newer version cancels it; the version check inside each step is
 * what guarantees correctness, and the sweep catches a lost event or a stopped runner.
 */

export const campaignSchedule = inngest.createFunction(
  {
    id: 'campaign-schedule',
    triggers: [campaignScheduleChanged],
    cancelOn: [
      {
        event: campaignScheduleChanged,
        if: 'async.data.campaignId == event.data.campaignId && async.data.scheduleVersion > event.data.scheduleVersion',
      },
    ],
    retries: 4,
  },
  async ({ event, step }) => {
    const { campaignId, scheduleVersion, startsAt, endsAt } = event.data;
    if (startsAt) {
      if (Date.parse(startsAt) > Date.now()) await step.sleepUntil('start-at', new Date(startsAt));
      await step.run('start', () => startStep(campaignId, scheduleVersion));
    }
    if (!endsAt) return 'no-end';
    await step.sleepUntil('end-at', new Date(endsAt));
    return step.run('end', () => endStep(campaignId, scheduleVersion));
  },
);

/** Every minute; works once per CAMPAIGN_SWEEP_SECONDS (§7). */
export const campaignSweep = inngest.createFunction(
  { id: 'campaign-sweep', triggers: [{ cron: '* * * * *' }], retries: 1 },
  async ({ step }) => step.run('sweep', () => sweepCampaigns()),
);
