import { listMyNotices } from '@/server/modules/support/incidents';
import { partnerRoute } from '@/server/route';

/** F10 P69: Notices from Foodz for 12 months, without the customer, the order or the date. */
export const GET = partnerRoute({
  name: 'partner.notices',
  rateLimit: 'partner.report-read',
  handler: ({ actor }) => listMyNotices(actor),
});
