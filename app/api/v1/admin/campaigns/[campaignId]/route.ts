import { getCampaignView } from '@/server/modules/campaigns/directory';
import { campaignIdInput } from '@/server/modules/campaigns/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §6.4: one campaign as its page shows it. */
export const GET = staffReadRoute({
  name: 'campaigns.get',
  rateLimit: 'campaign.read',
  permission: { campaign: ['read'] },
  input: campaignIdInput,
  handler: ({ actor, input }) => getCampaignView(actor, input.campaignId),
});
