import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { NoticesScreen } from '@/components/partner/support/reports-screens';
import { getActor } from '@/server/auth/session';
import { getStoreStatus } from '@/server/modules/menu/service';
import { listMyNotices } from '@/server/modules/support/incidents';
import { partnerTitle, requirePartnerState } from '../../state';

export const metadata: Metadata = { title: partnerTitle('Notices from Foodz') };

/** `/partner/profile/notices` (F10 design 2.8): warnings that reached him, under the rules. */
export default async function PartnerNoticesPage() {
  const { state, userId } = await requirePartnerState('/partner/profile/notices');
  if (state.screen !== 'home') redirect('/partner');
  const actor = await getActor();
  if (actor.kind !== 'user') redirect('/partner');
  const [notices, phone] = await Promise.all([
    listMyNotices(actor)
      .then((answer) => answer.rows)
      .catch(() => null),
    getStoreStatus()
      .then((status) => status.store.phone)
      .catch(() => null),
  ]);
  return (
    <NoticesScreen
      state={state}
      userId={userId}
      asOf={new Date().toISOString()}
      initial={notices}
      kitchenPhone={phone}
    />
  );
}
