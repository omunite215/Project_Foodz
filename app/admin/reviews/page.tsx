import type { Metadata } from 'next';
import { getReviewsPage } from '@/server/modules/reviews/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { ReviewsList } from '@/components/inbox/reviews-list';
import { reviewsQueryFrom } from '@/lib/admin/reviews-url';
import { inboxAccess, inboxPageMetadata } from '../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function generateMetadata(): Promise<Metadata> {
  return inboxPageMetadata('reviews', 'Reviews');
}

/**
 * Review moderation (F14, trimmed): the shared reviews in the first HTML. Roles without it get
 * the gate and no review data.
 */
export default async function ReviewsPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await inboxAccess('reviews');
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="messagesNoAccess" />
      </AdminPage>
    );
  }
  const initial = await getReviewsPage(access.actor, reviewsQueryFrom(await searchParams));
  return <ReviewsList initial={initial} />;
}
