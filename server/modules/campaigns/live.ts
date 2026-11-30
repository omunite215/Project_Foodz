import 'server-only';
import { channels } from '@/lib/realtime/channels';
import type { RealtimeEvents } from '@/lib/realtime/events';
import { inngest } from '@/server/jobs/client';
import { scheduleEvent } from '@/server/jobs/promotion-events';
import { logger } from '@/server/logger';
import { expireCatalog } from '@/server/modules/menu/cache';
import { publish } from '@/server/realtime/pusher';

/*
 * What follows a campaign change after its commit (§5.2 step 3): the storefront catalog expires,
 * open staff screens hear the ids (never text, Z17), and the start and end jobs get the new
 * schedule version. A failed send is logged; the sweep catches it.
 */

type CampaignChange = RealtimeEvents['campaigns.changed'];

export async function announceCampaign(
  change: Omit<CampaignChange, 'at'>,
  options: { where?: 'action' | 'anywhere'; at?: Date } = {},
) {
  await expireCatalog(options.where ?? 'action');
  try {
    await publish(channels.campaigns, 'campaigns.changed', {
      ...change,
      at: (options.at ?? new Date()).toISOString(),
    });
  } catch (error) {
    logger.warn({ err: error, campaignId: change.id }, 'campaign change not announced');
  }
}

export async function sendSchedule(data: {
  campaignId: string;
  scheduleVersion: number;
  startsAt: string | null;
  endsAt: string | null;
}) {
  try {
    await inngest.send(scheduleEvent(data));
  } catch (error) {
    logger.error(
      { err: error, campaignId: data.campaignId, alert: 'campaign-schedule-event' },
      'could not queue a campaign schedule event; the sweep will catch it',
    );
  }
}
