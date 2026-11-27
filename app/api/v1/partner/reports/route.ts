import { fileIncident, listMyReports } from '@/server/modules/support/incidents';
import { partnerRoute } from '@/server/route';

/** F10 P65.3, P66: send a report about one of his deliveries. */
export const POST = partnerRoute({
  name: 'partner.reports-send',
  rateLimit: 'partner.report',
  handler: ({ actor, body }) => fileIncident(actor, body),
});

/** F10 P68.1: his own reports, newest first (`?deliveryId=` for one delivery). */
export const GET = partnerRoute({
  name: 'partner.reports',
  rateLimit: 'partner.report-read',
  handler: ({ actor, query }) => listMyReports(actor, query),
});
