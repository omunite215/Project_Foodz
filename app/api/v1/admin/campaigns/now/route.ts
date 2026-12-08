import { getPlacementsNow } from '@/server/modules/campaigns/directory';
import { staffReadRoute } from '@/server/route';

/** F12 §6.2: "On the site now", one card per placement. */
export const GET = staffReadRoute({
  name: 'campaigns.now',
  rateLimit: 'campaign.read',
  permission: { campaign: ['read'] },
  handler: ({ actor }) => getPlacementsNow(actor),
});
