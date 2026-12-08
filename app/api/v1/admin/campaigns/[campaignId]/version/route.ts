import { getCampaignVersion } from '@/server/modules/campaigns/directory';
import { campaignVersionInput } from '@/server/modules/campaigns/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §7.2: one saved version of a campaign, to look at or restore. */
export const GET = staffReadRoute({
  name: 'campaigns.version',
  rateLimit: 'campaign.read',
  permission: { campaign: ['read'] },
  input: campaignVersionInput,
  handler: ({ actor, input }) => getCampaignVersion(actor, input),
});
