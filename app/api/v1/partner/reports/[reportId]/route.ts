import { getMyReport } from '@/server/modules/support/incidents';
import { partnerRoute } from '@/server/route';

/** F10 P68: one of his reports, with his own photos through 5-minute links; 404 for anyone else's. */
export const GET = partnerRoute({
  name: 'partner.report',
  rateLimit: 'partner.report-read',
  handler: ({ actor, params }) => getMyReport(actor, params),
});
