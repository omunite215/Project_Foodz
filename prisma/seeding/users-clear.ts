import type { Tx } from './earnings';

/**
 * F11: a ban keeps the orders it cancelled or let finish (RESTRICT) and may wait for a delivery.
 * Any seed that removes orders drops those links first, so a rerun after a ban (a QA pass, an
 * e2e run) starts clean instead of failing on user_ban_orders_order_id_fkey.
 */
export async function clearBanLinksForOrders(tx: Tx, orderIds: readonly string[]) {
  if (orderIds.length === 0) return;
  const ids = [...orderIds];
  await tx.$executeRaw`DELETE FROM user_ban_orders WHERE order_id = ANY (${ids}::uuid[])`;
  await tx.$executeRaw`
    DELETE FROM user_bans WHERE starts_after_delivery_id IN (
      SELECT id FROM deliveries WHERE order_id = ANY (${ids}::uuid[]))`;
}
