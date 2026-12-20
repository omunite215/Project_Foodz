import 'server-only';
import { eventType } from 'inngest';
import { z } from 'zod';

/*
 * F12's one domain event (contract §19): a campaign's schedule version moved. The payload is
 * instants and ids only; each step reads the campaign itself and acts only if the version holds.
 */

const instant = z.iso.datetime();

export const campaignScheduleChanged = eventType('campaign.schedule-changed', {
  schema: z
    .object({
      campaignId: z.uuid(),
      scheduleVersion: z.int().min(0),
      startsAt: instant.nullable(),
      endsAt: instant.nullable(),
    })
    .strict(),
});

/** The event for a version, with the id that drops a repeat send. */
export const scheduleEvent = (data: {
  campaignId: string;
  scheduleVersion: number;
  startsAt: string | null;
  endsAt: string | null;
}) =>
  campaignScheduleChanged.create(data, {
    id: `campaign-schedule-${data.campaignId}-${data.scheduleVersion}`,
  });
