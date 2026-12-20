import { InboxSkeleton } from '@/components/notifications/inbox-skeleton';

export default function PartnerNotificationsLoading() {
  return (
    <div className="mx-auto w-full max-w-md px-4 pt-20">
      <InboxSkeleton />
    </div>
  );
}
