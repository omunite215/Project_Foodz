import 'server-only';
import { channels } from '@/lib/realtime/channels';
import type { RealtimeEvents } from '@/lib/realtime/events';
import { logger } from '@/server/logger';
import { expireCatalog } from '@/server/modules/menu/cache';
import { publish } from '@/server/realtime/pusher';

/*
 * What follows a coupon change after its commit (§11.2 step 4): the storefront catalog expires
 * (its banners and offers carry the code's terms), and open staff screens hear the id.
 */

export async function announceCoupon(
  change: Omit<RealtimeEvents['coupons.changed'], 'at'>,
  options: { where?: 'action' | 'anywhere'; at?: Date } = {},
) {
  await expireCatalog(options.where ?? 'action');
  try {
    await publish(channels.coupons, 'coupons.changed', {
      ...change,
      at: (options.at ?? new Date()).toISOString(),
    });
  } catch (error) {
    logger.warn({ err: error, couponId: change.id }, 'coupon change not announced');
  }
}
