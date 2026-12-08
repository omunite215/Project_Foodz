import { getDishImpact } from '@/server/modules/dishes/impact';
import { dishImpactInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/**
 * F12.5 §5.7: what a change would do. POST, as the change can carry flavor names; the price and
 * delete impacts stay with whoever may make them (the service checks each kind).
 */
export const POST = staffReadRoute({
  name: 'menu.impact',
  rateLimit: 'menu.impact',
  permission: { menu: ['read'] },
  method: 'POST',
  input: dishImpactInput,
  handler: ({ actor, input }) => getDishImpact(actor, input),
});
