import { AdminPage } from '@/components/admin/admin-page';
import { InboxSkeleton } from '@/components/notifications/inbox-skeleton';

export default function StaffNotificationsLoading() {
  return (
    <AdminPage title="Notifications">
      <div className="mx-auto w-full max-w-[800px] px-4 pt-6 pb-12 lg:px-6">
        <InboxSkeleton />
      </div>
    </AdminPage>
  );
}
