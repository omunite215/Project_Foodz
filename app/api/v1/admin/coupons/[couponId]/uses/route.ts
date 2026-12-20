import { couponUsesInput } from '@/server/modules/coupons/schema';
import { getCouponUses } from '@/server/modules/coupons/uses';
import { staffReadRoute } from '@/server/route';

/**
 * F12 §10.4: a page of a coupon's uses. POST, so a search for a customer's name stays out of
 * addresses and logs.
 */
export const POST = staffReadRoute({
  name: 'coupons.uses',
  rateLimit: 'coupon.uses',
  permission: { coupon: ['read-uses'] },
  method: 'POST',
  input: couponUsesInput,
  handler: ({ actor, input }) => getCouponUses(actor, input),
});
