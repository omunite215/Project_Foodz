import { checkDishName } from '@/server/modules/dishes/directory';
import { checkDishNameInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/** F12.5 §5.8: whether a name is free, while it is typed. POST: the name stays out of logs. */
export const POST = staffReadRoute({
  name: 'menu.check-name',
  rateLimit: 'menu.field-check',
  permission: { menu: ['read'] },
  method: 'POST',
  input: checkDishNameInput,
  handler: ({ actor, input }) => checkDishName(actor, input),
});
