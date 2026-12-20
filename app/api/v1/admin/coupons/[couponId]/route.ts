import { getCouponView } from '@/server/modules/coupons/directory';
import { couponIdInput } from '@/server/modules/coupons/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §10.2: one coupon as its page shows it. */
export const GET = staffReadRoute({
  name: 'coupons.get',
  rateLimit: 'coupon.read',
  permission: { coupon: ['read'] },
  input: couponIdInput,
  handler: ({ actor, input }) => getCouponView(actor, input.couponId),
});
