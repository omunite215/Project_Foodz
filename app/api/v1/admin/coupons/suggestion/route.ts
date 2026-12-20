import { suggestCouponCode } from '@/server/modules/coupons/service';
import { staffReadRoute } from '@/server/route';

/** F12 §10.3: "Make one up", a code nobody has used. */
export const GET = staffReadRoute({
  name: 'coupons.suggest',
  rateLimit: 'coupon.suggest',
  permission: { coupon: ['create'] },
  handler: ({ actor }) => suggestCouponCode(actor),
});
