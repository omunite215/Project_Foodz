import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { CampaignBuilder } from '@/components/promotions/campaign-builder';
import { promotionsAccess, promotionsPageMetadata } from '../../staff-access';
import { loadBuilderData } from '../builder-data';

export function generateMetadata(): Promise<Metadata> {
  return promotionsPageMetadata('campaigns', 'New campaign');
}

/** A new campaign (F12 design 2): the placement first, then its fields and the preview. */
export default async function NewCampaignPage() {
  const access = await promotionsAccess('campaigns');
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="campaignsNoAccess" />
      </AdminPage>
    );
  }
  const data = await loadBuilderData(access.actor);
  return <CampaignBuilder initial={null} view="campaign" history={null} {...data} />;
}
