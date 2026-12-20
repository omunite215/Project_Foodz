import { getCouponHistory } from '@/server/modules/coupons/directory';
import { couponHistoryInput } from '@/server/modules/coupons/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §10.5: a coupon's history, 50 entries a page. */
export const GET = staffReadRoute({
  name: 'coupons.history',
  rateLimit: 'coupon.read',
  permission: { coupon: ['read'] },
  input: couponHistoryInput,
  handler: ({ actor, input }) => getCouponHistory(actor, input),
});
