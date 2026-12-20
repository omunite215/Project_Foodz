import { getCampaignsPage } from '@/server/modules/campaigns/directory';
import { campaignsQueryInput } from '@/server/modules/campaigns/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §6.1: a tab of the campaigns list, as `campaignsListAction` reads it. */
export const GET = staffReadRoute({
  name: 'campaigns.list',
  rateLimit: 'campaign.read',
  permission: { campaign: ['read'] },
  input: campaignsQueryInput,
  handler: ({ actor, input }) => getCampaignsPage(actor, input),
});
