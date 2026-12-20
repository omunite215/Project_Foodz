import { previewCustomerWords } from '@/server/modules/coupons/directory';
import { previewCustomerWordsInput } from '@/server/modules/coupons/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §10.3: "What customers see" for unsaved terms (POST: the terms are the input). */
export const POST = staffReadRoute({
  name: 'coupons.preview-words',
  rateLimit: 'coupon.preview',
  permission: { coupon: ['read'] },
  method: 'POST',
  input: previewCustomerWordsInput,
  handler: ({ actor, input }) => previewCustomerWords(actor, input),
});
