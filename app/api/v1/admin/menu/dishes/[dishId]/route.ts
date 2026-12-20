import { getDishEditor } from '@/server/modules/dishes/directory';
import { dishIdInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/** F12.5 §5.3: one dish as its page shows it. */
export const GET = staffReadRoute({
  name: 'menu.dish',
  rateLimit: 'menu.read',
  permission: { menu: ['read'] },
  input: dishIdInput,
  handler: ({ actor, input }) => getDishEditor(actor, input.dishId),
});
