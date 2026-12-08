import type { Metadata } from 'next';
import { getActor } from '@/server/auth/session';
import { listMyOrders } from '@/server/modules/orders/service';
import { listMyCredits } from '@/server/modules/support/help';
import { StoreCredit } from '@/components/credit/store-credit';
import { STORE_TIME_ZONE } from '@/lib/order-text';
import { loadStoreStatus } from '@/lib/storefront-data';

export const metadata: Metadata = { title: 'Store credit' };

/** Her store credit (F10 design 1.19): available first, then past; the code is never shown. */
export default async function StoreCreditPage() {
  const actor = await getActor();
  if (actor.kind !== 'user') return null;
  const [credits, orders, status] = await Promise.all([
    listMyCredits(actor).catch(() => null),
    listMyOrders(actor).catch(() => null),
    loadStoreStatus(),
  ]);
  const orderLinks = Object.fromEntries(
    [...(orders?.inProgress ?? []), ...(orders?.past ?? [])].map((order) => [
      order.number,
      order.id,
    ]),
  );
  return (
    <StoreCredit
      initial={credits}
      timeZone={status?.timeZone ?? STORE_TIME_ZONE}
      orderLinks={orderLinks}
    />
  );
}
