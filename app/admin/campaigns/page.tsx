import type { Metadata } from 'next';
import { AppError } from '@/server/errors';
import { limitedRead } from '@/server/limit-key';
import {
  getCampaignsPage,
  getPlacementsNow,
  getTimeline,
} from '@/server/modules/campaigns/directory';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { CampaignsList } from '@/components/promotions/campaigns-list';
import { campaignsAddressFrom } from '@/lib/admin/promotions-url';
import { promotionsAccess, promotionsPageMetadata } from '../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function generateMetadata(): Promise<Metadata> {
  return promotionsPageMetadata('campaigns', 'Campaigns');
}

/**
 * The campaign list (F12 design 1, A103): "On the site now" and the first page (or the timeline)
 * in the HTML, read from the address leniently. KITCHEN and SUPPORT get the no-access page with no
 * campaign data (A118.2, A118.3).
 */
export default async function CampaignsPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await promotionsAccess('campaigns');
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="campaignsNoAccess" />
      </AdminPage>
    );
  }
  const address = campaignsAddressFrom(await searchParams);
  // A search in the address counts against the list's own read limit (F12.5 L1).
  const listing = (
    address.query.q
      ? limitedRead('campaign.read', access.actor, () =>
          getCampaignsPage(access.actor, address.query),
        )
      : getCampaignsPage(access.actor, address.query)
  ).catch(async (error: unknown) => {
    // Too many reads: the list shows without the search.
    if (!(error instanceof AppError) || error.code !== 'RATE_LIMITED' || !address.query.q)
      throw error;
    return getCampaignsPage(access.actor, { ...address.query, q: '' });
  });
  const [initial, now, timeline] = await Promise.all([
    listing,
    getPlacementsNow(access.actor).catch(() => null),
    address.view === 'timeline'
      ? getTimeline(access.actor, {
          ...(address.from ? { from: address.from } : {}),
          ...(address.query.placement === 'all' ? {} : { placement: address.query.placement }),
        }).catch(() => null)
      : Promise.resolve(null),
  ]);
  return <CampaignsList initial={initial} initialNow={now} initialTimeline={timeline} />;
}
