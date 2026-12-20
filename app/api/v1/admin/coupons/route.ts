import { getCouponsPage } from '@/server/modules/coupons/directory';
import { couponsQueryInput } from '@/server/modules/coupons/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §10.1: a tab of the coupons list, as `couponsListAction` reads it. */
export const GET = staffReadRoute({
  name: 'coupons.list',
  rateLimit: 'coupon.read',
  permission: { coupon: ['read'] },
  input: couponsQueryInput,
  handler: ({ actor, input }) => getCouponsPage(actor, input),
});
