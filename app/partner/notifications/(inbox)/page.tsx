import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getActor } from '@/server/auth/session';
import { listNotifications } from '@/server/modules/notifications/service';
import { NotificationInbox } from '@/components/notifications/notification-inbox';
import { PartnerNotificationsFrame } from '@/components/notifications/partner-notifications';
import { RETENTION_WORDS } from '@/lib/notifications/text';
import { STORE_TIME_ZONE } from '@/lib/order-text';
import { firstParam } from '@/lib/search-params';
import { partnerTitle, requirePartnerState } from '../../state';

export const metadata: Metadata = { title: partnerTitle('Notifications') };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** `/partner/notifications` (F17 design 6): an approved partner's notices, in the app's theme. */
export default async function PartnerNotificationsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const { state, userId } = await requirePartnerState('/partner/notifications');
  if (state.screen !== 'home') redirect('/partner');
  const actor = await getActor();
  if (actor.kind !== 'user') redirect('/partner');
  const before = firstParam((await searchParams).before);
  const initial = await listNotifications(actor, { surface: 'partner', before }).catch(() => null);
  return (
    <PartnerNotificationsFrame title="Notifications" back="/partner">
      <NotificationInbox
        surface="partner"
        userId={userId}
        initial={initial}
        olderPage={Boolean(before)}
        asOf={new Date().toISOString()}
        timeZone={STORE_TIME_ZONE}
        tone="partner"
        heading={
          <div>
            <h1 className="text-body-2 font-semibold text-strong">Notifications</h1>
            <p className="mt-1 text-body-5 text-muted-foreground">{RETENTION_WORDS}</p>
          </div>
        }
      />
    </PartnerNotificationsFrame>
  );
}
