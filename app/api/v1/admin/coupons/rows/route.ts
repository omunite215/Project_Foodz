import { getCouponRows } from '@/server/modules/coupons/directory';
import { couponRowsInput } from '@/server/modules/coupons/schema';
import { staffReadRoute } from '@/server/route';

/** F12 design 1.10: rows a list still holds, read again by id whatever their tab now. */
export const GET = staffReadRoute({
  name: 'coupons.rows',
  rateLimit: 'coupon.read',
  permission: { coupon: ['read'] },
  input: couponRowsInput,
  handler: ({ actor, input }) => getCouponRows(actor, input.ids),
});
