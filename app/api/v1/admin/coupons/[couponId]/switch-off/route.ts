import { previewSwitchOff } from '@/server/modules/coupons/directory';
import { previewSwitchOffInput } from '@/server/modules/coupons/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §11.3: what switching this code off does, for its dialog. Changes nothing. */
export const GET = staffReadRoute({
  name: 'coupons.preview-switch-off',
  rateLimit: 'coupon.read',
  permission: { coupon: ['update'] },
  input: previewSwitchOffInput,
  handler: ({ actor, input }) => previewSwitchOff(actor, input),
});
