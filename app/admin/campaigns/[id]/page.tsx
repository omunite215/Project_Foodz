import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { UserActor } from '@/server/auth/session';
import { AppError } from '@/server/errors';
import { getCampaignHistory, getCampaignView } from '@/server/modules/campaigns/directory';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { CampaignBuilder } from '@/components/promotions/campaign-builder';
import { firstParam } from '@/lib/search-params';
import { promotionsAccess, promotionsPageMetadata } from '../../staff-access';
import { loadBuilderData } from '../builder-data';

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One read per request, shared by the page and its title; unknown or deleted is null. */
const loadCampaign = cache(async (actor: UserActor, id: string) => {
  if (!UUID.test(id)) return null;
  try {
    return await getCampaignView(actor, id);
  } catch (error) {
    if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
});

const viewOf = (value: string | undefined) => (value === 'history' ? 'history' : 'campaign');

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const access = await promotionsAccess('campaigns');
  if (access.kind !== 'allowed') return promotionsPageMetadata('campaigns', 'Campaigns');
  const campaign = await loadCampaign(access.actor, (await params).id);
  if (!campaign) notFound();
  const history = viewOf(firstParam((await searchParams).view)) === 'history';
  return { title: history ? `${campaign.content.title} history` : campaign.content.title };
}

/** A campaign (F12 design 2 and 4): the builder, or its history. */
export default async function CampaignPage({ params, searchParams }: Props) {
  const access = await promotionsAccess('campaigns');
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="campaignsNoAccess" />
      </AdminPage>
    );
  }
  const id = (await params).id;
  const campaign = await loadCampaign(access.actor, id);
  if (!campaign) notFound();
  const view = viewOf(firstParam((await searchParams).view));
  const [data, history] = await Promise.all([
    loadBuilderData(access.actor),
    view === 'history'
      ? getCampaignHistory(access.actor, { campaignId: id }).catch(() => null)
      : Promise.resolve(null),
  ]);
  return (
    <CampaignBuilder
      key={`${id}-${view}`}
      initial={campaign}
      view={view}
      history={history}
      {...data}
    />
  );
}
