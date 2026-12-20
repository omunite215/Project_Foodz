import { checkDishAddress } from '@/server/modules/dishes/directory';
import { checkDishAddressInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/** F12.5 §5.8: whether an address is free, while it is typed. */
export const POST = staffReadRoute({
  name: 'menu.check-address',
  rateLimit: 'menu.field-check',
  permission: { menu: ['read'] },
  method: 'POST',
  input: checkDishAddressInput,
  handler: ({ actor, input }) => checkDishAddress(actor, input),
});
