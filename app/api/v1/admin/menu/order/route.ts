import { getMenuOrder } from '@/server/modules/dishes/directory';
import { menuOrderInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/** F12.5 §5.6: one category's menu order. */
export const GET = staffReadRoute({
  name: 'menu.order',
  rateLimit: 'menu.read',
  permission: { menu: ['read'] },
  input: menuOrderInput,
  handler: ({ actor, input }) => getMenuOrder(actor, input.cuisine),
});
