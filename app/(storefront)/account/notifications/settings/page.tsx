import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isStaff } from '@/server/auth/roles';
import { getActor } from '@/server/auth/session';
import { notificationSettings } from '@/server/modules/notifications/service';
import { BackLink } from '@/components/account/back-link';
import { AccountPageHead } from '@/components/account/settings-card';
import { SettingsMatrix } from '@/components/notifications/settings-matrix';
import { firstParam } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Notification settings', robots: { index: false } };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** What we tell her, in the app and by email (F17 design 3), with or without scripts. */
export default async function NotificationSettingsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const actor = await getActor();
  if (actor.kind !== 'user') return null;
  if (isStaff(actor.role)) redirect('/admin/notifications/settings');
  const query = await searchParams;
  const view = await notificationSettings(actor, { surface: 'store' });
  return (
    <div>
      <BackLink href="/account/notifications">Back to notifications</BackLink>
      <AccountPageHead title="Notification settings" className="mt-6 mb-8" />
      <SettingsMatrix
        view={view}
        saved={firstParam(query.saved) === '1'}
        error={firstParam(query.error) ?? null}
      />
    </div>
  );
}
