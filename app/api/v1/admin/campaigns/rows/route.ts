import { getCampaignRows } from '@/server/modules/campaigns/directory';
import { campaignRowsInput } from '@/server/modules/campaigns/schema';
import { staffReadRoute } from '@/server/route';

/** F12 design 1.10: rows a list still holds, read again by id whatever their tab now. */
export const GET = staffReadRoute({
  name: 'campaigns.rows',
  rateLimit: 'campaign.read',
  permission: { campaign: ['read'] },
  input: campaignRowsInput,
  handler: ({ actor, input }) => getCampaignRows(actor, input.ids),
});
