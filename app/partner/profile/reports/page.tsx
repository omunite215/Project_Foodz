import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ReportsScreen } from '@/components/partner/support/reports-screens';
import { getActor } from '@/server/auth/session';
import { getStoreStatus } from '@/server/modules/menu/service';
import { listMyReports } from '@/server/modules/support/incidents';
import { partnerTitle, requirePartnerState } from '../../state';

export const metadata: Metadata = { title: partnerTitle('Your reports') };

/**
 * `/partner/profile/reports` (F10 design 2.7): his own reports, newest first, in the first HTML;
 * approved partners and the demo partner (practice rows).
 */
export default async function PartnerReportsPage() {
  const { state, userId } = await requirePartnerState('/partner/profile/reports');
  if (state.screen !== 'home') redirect('/partner');
  const actor = await getActor();
  if (actor.kind !== 'user') redirect('/partner');
  const [reports, timeZone] = await Promise.all([
    listMyReports(actor, {})
      .then((answer) => answer.rows)
      .catch(() => null),
    getStoreStatus()
      .then((status) => status.timeZone)
      .catch(() => 'America/New_York'),
  ]);
  return (
    <ReportsScreen
      state={state}
      userId={userId}
      asOf={new Date().toISOString()}
      initial={reports}
      timeZone={timeZone}
    />
  );
}
