import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/admin-page';
import { OverviewNoAccess } from '@/components/overview/overview-gate';
import { OverviewPage } from '@/components/overview/overview-page';
import { storeDateAt } from '@/lib/analytics/compare';
import { overviewLayoutOf } from '@/lib/analytics/sections';
import { STORE_TIME_ZONE } from '@/lib/order-text';
import { overviewAccess, overviewMetadata } from './access';

export function generateMetadata(): Promise<Metadata> {
  return overviewMetadata();
}

/**
 * The overview (F16 A214): Today so far and the role's sections for a range read from the
 * address. ADMIN and the demo admin see all nine, SUPPORT the service side, CONTENT_EDITOR
 * campaigns and dishes; KITCHEN gets the no-access page; customers and partners never reach
 * here (the layout's 404). Each section reads on its own in the browser, checked again there.
 */
export default async function OverviewRoute() {
  const access = await overviewAccess();
  if (access.kind === 'handledByLayout') return null;
  const layout =
    access.kind === 'allowed' ? overviewLayoutOf(access.actor.role, access.actor.isDemo) : null;
  if (access.kind === 'noAccess' || !layout) {
    return (
      <AdminPage>
        <OverviewNoAccess back={access.kind === 'noAccess' ? access.back : null} />
      </AdminPage>
    );
  }
  return <OverviewPage layout={layout} today={storeDateAt(new Date(), STORE_TIME_ZONE)} />;
}
