import { ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getActor } from '@/server/auth/session';
import { notificationSettings } from '@/server/modules/notifications/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { SettingsMatrix } from '@/components/notifications/settings-matrix';
import { Button } from '@/components/ui/button';
import { firstParam } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Notification settings' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Staff notification settings (F17 design 7.6): the rows their role has, changes audited. */
export default async function StaffNotificationSettingsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const actor = await getActor();
  if (actor.kind !== 'user') return null;
  if (actor.role === 'kitchen') {
    return (
      <AdminPage title="Notification settings">
        <StaffGate kind="noAccess" />
      </AdminPage>
    );
  }
  const query = await searchParams;
  const view = await notificationSettings(actor, { surface: 'staff' });
  return (
    <AdminPage title="Notification settings">
      <div className="mx-auto w-full max-w-[800px] px-4 pt-4 pb-12 lg:px-6">
        <Button asChild variant="ghost" size="touch" className="-ml-3">
          <Link href="/admin/notifications">
            <ArrowLeft className="size-5" aria-hidden />
            Back to notifications
          </Link>
        </Button>
        <div className="mt-4">
          <SettingsMatrix
            view={view}
            saved={firstParam(query.saved) === '1'}
            error={firstParam(query.error) ?? null}
          />
        </div>
      </div>
    </AdminPage>
  );
}
