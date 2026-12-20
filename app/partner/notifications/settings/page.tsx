import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getActor } from '@/server/auth/session';
import { notificationSettings } from '@/server/modules/notifications/service';
import { PartnerNotificationsFrame } from '@/components/notifications/partner-notifications';
import { SettingsMatrix } from '@/components/notifications/settings-matrix';
import { firstParam } from '@/lib/search-params';
import { partnerTitle, requirePartnerState } from '../../state';

export const metadata: Metadata = { title: partnerTitle('Notification settings') };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** `/partner/notifications/settings` (F17 design 6.3): the statement and warnings switches. */
export default async function PartnerNotificationSettingsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const { state } = await requirePartnerState('/partner/notifications/settings');
  if (state.screen !== 'home') redirect('/partner');
  const actor = await getActor();
  if (actor.kind !== 'user') redirect('/partner');
  const query = await searchParams;
  const view = await notificationSettings(actor, { surface: 'partner' });
  return (
    <PartnerNotificationsFrame title="Notification settings" back="/partner/notifications">
      <h1 className="sr-only">Notification settings</h1>
      <SettingsMatrix
        view={view}
        saved={firstParam(query.saved) === '1'}
        error={firstParam(query.error) ?? null}
        tone="partner"
      />
    </PartnerNotificationsFrame>
  );
}
