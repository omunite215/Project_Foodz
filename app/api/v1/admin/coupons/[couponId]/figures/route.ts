import { couponIdInput } from '@/server/modules/coupons/schema';
import { getCouponFigures } from '@/server/modules/coupons/uses';
import { staffReadRoute } from '@/server/route';

/** F12 §10.4: a coupon's figures (uses, money given, first orders). */
export const GET = staffReadRoute({
  name: 'coupons.figures',
  rateLimit: 'coupon.uses',
  permission: { coupon: ['read-uses'] },
  input: couponIdInput,
  handler: ({ actor, input }) => getCouponFigures(actor, input),
});
