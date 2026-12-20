import { getTimeline } from '@/server/modules/campaigns/directory';
import { timelineInput } from '@/server/modules/campaigns/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §6.3: two weeks of campaigns from a day, per placement. */
export const GET = staffReadRoute({
  name: 'campaigns.timeline',
  rateLimit: 'campaign.read',
  permission: { campaign: ['read'] },
  input: timelineInput,
  handler: ({ actor, input }) => getTimeline(actor, input),
});
