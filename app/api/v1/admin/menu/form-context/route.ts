import { getDishFormContext } from '@/server/modules/dishes/directory';
import { dishFormContextInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/** F12.5 §5.2: what the new-dish form needs before anything is typed. */
export const GET = staffReadRoute({
  name: 'menu.form-context',
  rateLimit: 'menu.read',
  permission: { menu: ['read'] },
  input: dishFormContextInput,
  handler: ({ actor }) => getDishFormContext(actor),
});
