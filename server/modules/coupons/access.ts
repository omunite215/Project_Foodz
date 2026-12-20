import 'server-only';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { AppError } from '@/server/errors';
import { getStoreStatus } from '@/server/modules/menu/service';

/*
 * The coupon reads' shared first steps: who may read, and the store's time zone for the words.
 * A leaf, so the directory, store credit, uses and the service can all import it.
 */

export function requireCouponRead(
  actor: UserActor,
  permission: 'read' | 'read-uses' | 'pick' = 'read',
) {
  if (!can(actor.role, { coupon: [permission] })) {
    throw new AppError('FORBIDDEN', 'You do not have access to this.', 403);
  }
}

export const zoneAt = async (now: Date) => (await getStoreStatus(now)).timeZone;
