import type { Metadata } from 'next';
import { getActor } from '@/server/auth/session';
import { needsAttention } from '@/server/modules/notifications/attention';
import { listNotifications } from '@/server/modules/notifications/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { AttentionCard } from '@/components/notifications/attention-card';
import { NotificationInbox } from '@/components/notifications/notification-inbox';
import { RETENTION_WORDS } from '@/lib/notifications/text';
import { STORE_TIME_ZONE } from '@/lib/order-text';
import { firstParam } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Notifications' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * The staff inbox (F17 design 7): Needs attention first, worked out from the reads the role may
 * see, then the person's own notifications. KITCHEN has no inbox and gets the no-access page;
 * guests, customers, partners and the two-factor gate are handled by the `/admin` layout.
 */
export default async function StaffNotificationsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const actor = await getActor();
  if (actor.kind !== 'user') return null;
  if (actor.role === 'kitchen') {
    return (
      <AdminPage title="Notifications">
        <StaffGate kind="noAccess" />
      </AdminPage>
    );
  }
  const before = firstParam((await searchParams).before);
  const [initial, attention] = await Promise.all([
    listNotifications(actor, { surface: 'staff', before }).catch(() => null),
    needsAttention(actor).catch(() => null),
  ]);
  return (
    <AdminPage title="Notifications">
      <div className="mx-auto w-full max-w-[800px] px-4 pt-6 pb-12 lg:px-6">
        {attention ? (
          <AttentionCard
            lines={attention.lines}
            more={attention.more}
            unavailable={attention.unavailable}
            timeZone={STORE_TIME_ZONE}
          />
        ) : (
          <AttentionCard lines={[]} more={0} unavailable={['all']} timeZone={STORE_TIME_ZONE} />
        )}
        <div className="mt-10">
          <NotificationInbox
            surface="staff"
            userId={actor.userId}
            initial={initial}
            olderPage={Boolean(before)}
            asOf={new Date().toISOString()}
            timeZone={STORE_TIME_ZONE}
            heading={
              <div>
                <h2 className="text-body-3 font-semibold text-neutral-1">Your notifications</h2>
                <p className="mt-1 text-body-5 text-muted-foreground">{RETENTION_WORDS}</p>
              </div>
            }
          />
        </div>
      </div>
    </AdminPage>
  );
}
