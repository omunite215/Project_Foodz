import { previewCouponChange } from '@/server/modules/coupons/directory';
import { previewCouponChangeInput } from '@/server/modules/coupons/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §11.1: the review before a coupon is created or saved (POST: the terms are the input). */
export const POST = staffReadRoute({
  name: 'coupons.preview-change',
  rateLimit: 'coupon.read',
  permission: { coupon: ['update'] },
  method: 'POST',
  input: previewCouponChangeInput,
  handler: ({ actor, input }) => previewCouponChange(actor, input),
});
