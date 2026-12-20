import { getDishesPage } from '@/server/modules/dishes/directory';
import { dishesListInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/** F12.5 §5.1: a page of the menu list. A search goes through POST `dishes/search`. */
export const GET = staffReadRoute({
  name: 'menu.dishes',
  rateLimit: 'menu.read',
  permission: { menu: ['read'] },
  input: dishesListInput,
  handler: ({ actor, input }) => getDishesPage(actor, { ...input, q: '' }),
});
