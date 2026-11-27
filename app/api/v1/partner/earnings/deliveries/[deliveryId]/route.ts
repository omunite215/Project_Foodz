import { getEarningsDelivery } from '@/server/modules/earnings/service';
import { reportsForDelivery } from '@/server/modules/support/incidents';
import { partnerRoute } from '@/server/route';

/**
 * F9 P55.2: one paid delivery's steps and pay; 404 for anything he wasn't paid for. F10 (P66)
 * adds his reports on it and until when he may send one, composed here so earnings never reads
 * support.
 */
export const GET = partnerRoute({
  name: 'partner.earnings-delivery',
  rateLimit: 'earnings.read',
  handler: async ({ actor, params }) => {
    const detail = await getEarningsDelivery(actor, params);
    return { ...detail, ...(await reportsForDelivery(actor, detail.deliveryId)) };
  },
});
