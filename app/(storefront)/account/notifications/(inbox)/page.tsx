import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { isStaff } from '@/server/auth/roles';
import { getActor } from '@/server/auth/session';
import { listNotifications } from '@/server/modules/notifications/service';
import { AccountPageHead } from '@/components/account/settings-card';
import { NotificationInbox } from '@/components/notifications/notification-inbox';
import { Button } from '@/components/ui/button';
import { RETENTION_WORDS } from '@/lib/notifications/text';
import { STORE_TIME_ZONE } from '@/lib/order-text';
import { firstParam } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Notifications', robots: { index: false } };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Her notifications (F17 design 2): drawn on the server with the first 20, so the list and the
 * bell agree in the first HTML. Staff have their own inbox (A239.7). `?before=` is the next page
 * without scripts.
 */
export default async function NotificationsPage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await getActor();
  if (actor.kind !== 'user') return null;
  if (isStaff(actor.role)) redirect('/admin/notifications');
  const before = firstParam((await searchParams).before);
  const initial = await listNotifications(actor, { surface: 'store', before }).catch(() => null);
  return (
    <NotificationInbox
      surface="store"
      userId={actor.userId}
      initial={initial}
      olderPage={Boolean(before)}
      asOf={new Date().toISOString()}
      timeZone={STORE_TIME_ZONE}
      heading={<AccountPageHead title="Notifications" subtitle={RETENTION_WORDS} />}
      emptyAction={
        <Button asChild size="touch">
          <Link href="/menu">Browse the menu</Link>
        </Button>
      }
    />
  );
}
