import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';

export const metadata: Metadata = { title: 'Campaign not found' };

/** An unknown or deleted campaign (F12 design 2.14), with a 404. */
export default function CampaignNotFound() {
  return (
    <AdminPage title="Campaigns" titleAs="p">
      <StaffGate kind="campaignNotFound" />
    </AdminPage>
  );
}
