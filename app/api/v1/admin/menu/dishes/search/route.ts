import { getDishesPage } from '@/server/modules/dishes/directory';
import { dishesQueryInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/** F12.5 §5.1: the menu list searched. POST, so what was typed stays out of addresses and logs. */
export const POST = staffReadRoute({
  name: 'menu.dishes-search',
  rateLimit: 'menu.read',
  permission: { menu: ['read'] },
  method: 'POST',
  input: dishesQueryInput,
  handler: ({ actor, input }) => getDishesPage(actor, input),
});
