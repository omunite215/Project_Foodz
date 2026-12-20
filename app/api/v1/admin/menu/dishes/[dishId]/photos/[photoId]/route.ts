import { getPhotoRestore } from '@/server/modules/dishes/directory';
import { photoRestoreInput } from '@/server/modules/dishes/schema';
import { staffReadRoute } from '@/server/route';

/** F12.5 §5.5: a removed photo, ready to go back through the next save. Nothing is written. */
export const GET = staffReadRoute({
  name: 'menu.photo-restore',
  rateLimit: 'menu.read',
  permission: { menu: ['read'] },
  input: photoRestoreInput,
  handler: ({ actor, input }) => getPhotoRestore(actor, input),
});
