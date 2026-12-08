import { getPickableCoupons } from '@/server/modules/coupons/directory';
import { staffReadRoute } from '@/server/route';

/** F12 §6.6: the codes a campaign may show (content editors reach this one only). */
export const GET = staffReadRoute({
  name: 'coupons.pickable',
  rateLimit: 'campaign.read',
  permission: { coupon: ['pick'] },
  handler: ({ actor }) => getPickableCoupons(actor),
});
