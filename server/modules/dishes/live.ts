import 'server-only';
import { channels } from '@/lib/realtime/channels';
import type { MenuChangedEvent, RealtimeEventName, RealtimeEvents } from '@/lib/realtime/events';
import { inngest } from '@/server/jobs/client';
import { UNPAID_CANCEL_PAGE, unpaidCancelEvent } from '@/server/jobs/menu-events';
import { logger } from '@/server/logger';
import { expireCatalog } from '@/server/modules/menu/cache';
import { countHourly } from '@/server/modules/partners/location-store';
import { publish } from '@/server/realtime/pusher';

/*
 * What follows a dish write after its commit (F12.5 §4, §12, §13, §15): the storefront catalog
 * expires when customers could see the change, open menu screens hear ids and kinds (never text,
 * H14.1), the boards hear a dish leave or come back, and the hourly alerts count. A failure here
 * is logged; the write stands.
 */

export interface MenuEffects {
  /** Customers could see it: the catalog expires (§8.5). */
  expire: boolean;
  changes: Omit<MenuChangedEvent, 'at'>[];
  /** On `private-ops`: dishes that left or came on the menu. */
  left?: string[];
  back?: string[];
  /** On `private-ops`: the kitchen's switch moved by an Undo from here. */
  availability?: { dishId: string; available: boolean }[];
  at: Date;
}

export async function announceMenu(effects: MenuEffects): Promise<void> {
  if (effects.expire) {
    try {
      await expireCatalog('action');
    } catch (error) {
      logger.warn({ err: error }, 'menu catalog not expired after a dish write');
    }
  }
  const at = effects.at.toISOString();
  await Promise.all([
    ...effects.changes.map((change) =>
      tell(channels.menu, 'menu.changed', { ...change, at }, change.dishId),
    ),
    ...(effects.left ?? []).map((dishId) =>
      tell(channels.ops, 'menu.dish-left', { dishId, at }, dishId),
    ),
    ...(effects.back ?? []).map((dishId) =>
      tell(channels.ops, 'menu.dish-back', { dishId, at }, dishId),
    ),
    ...(effects.availability ?? []).map(({ dishId, available }) =>
      tell(channels.ops, 'menu.availability-changed', { dishId, available, at }, dishId),
    ),
  ]);
}

/** One message; a failure is logged and the others still go. */
async function tell<E extends RealtimeEventName>(
  channel: string,
  event: E,
  data: RealtimeEvents[E],
  dishId: string | null,
) {
  try {
    await publish(channel, event, data);
  } catch (error) {
    logger.warn({ err: error, dishId, event }, 'menu change not announced');
  }
}

/** §12: the 5th price cut of 30% or more, and the 10th hide, in an hour log an alert once. */
export async function noteAlert(
  alert: 'menu-price-cuts' | 'menu-hides',
  userId: string,
): Promise<void> {
  const threshold = alert === 'menu-price-cuts' ? 5 : 10;
  try {
    const count = await countHourly(alert, userId);
    if (count === threshold) {
      logger.warn({ alert, userId, count }, 'many menu changes by one person this hour');
    }
  } catch (error) {
    logger.warn({ err: error, alert }, 'menu alert not counted');
  }
}

/** §4.5: unpaid orders the hide didn't settle inline go to the background retry, a page each. */
export async function requestUnpaidCancel(data: {
  dishId: string;
  eventId: string;
  orderIds: string[];
  by: string;
}): Promise<boolean> {
  const pages = Array.from(
    { length: Math.ceil(data.orderIds.length / UNPAID_CANCEL_PAGE) },
    (_, index) => data.orderIds.slice(index * UNPAID_CANCEL_PAGE, (index + 1) * UNPAID_CANCEL_PAGE),
  );
  try {
    await Promise.all(
      pages.map((orderIds, index) =>
        inngest.send(unpaidCancelEvent({ ...data, orderIds }, index + 1)),
      ),
    );
    return true;
  } catch (error) {
    logger.error(
      { err: error, dishId: data.dishId, alert: 'menu-unpaid-cancel-event' },
      'could not queue the unpaid orders of a hidden dish',
    );
    return false;
  }
}
