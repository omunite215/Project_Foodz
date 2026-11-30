import { reportProblem } from '@/server/modules/tracking/service';
import { partnerRoute } from '@/server/route';

/**
 * A problem at the door (F8 P43). The route's limit admits every kind; the service then counts
 * the kind under F8's limit, or an accident or safety report under its own (F10 P67.2).
 */
export const POST = partnerRoute({
  name: 'partner.deliveries.problem',
  rateLimit: 'partner.problem-route',
  handler: ({ actor, params, body }) => reportProblem(actor, params.deliveryId ?? '', body),
});
