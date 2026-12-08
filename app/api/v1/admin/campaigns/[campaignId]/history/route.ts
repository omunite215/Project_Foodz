import { getCampaignHistory } from '@/server/modules/campaigns/directory';
import { campaignHistoryInput } from '@/server/modules/campaigns/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §7: a campaign's history, 50 entries a page. */
export const GET = staffReadRoute({
  name: 'campaigns.history',
  rateLimit: 'campaign.read',
  permission: { campaign: ['read'] },
  input: campaignHistoryInput,
  handler: ({ actor, input }) => getCampaignHistory(actor, input),
});
