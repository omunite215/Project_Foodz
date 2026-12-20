import { getDishHistory } from '@/server/modules/dishes/directory';
import { dishHistoryInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/** F12.5 §5.4: a dish's history, a page at a time; the demo admin's names and orders are cut. */
export const GET = staffReadRoute({
  name: 'menu.history',
  rateLimit: 'menu.read',
  permission: { menu: ['read'] },
  input: dishHistoryInput,
  handler: ({ actor, input }) => getDishHistory(actor, input),
});
