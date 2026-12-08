import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';

export const metadata: Metadata = { title: 'Account not found' };

/** An unknown, deleted or unseen account (SUPPORT on a staff id, A94.2, A94.5), with a 404. */
export default function AccountNotFound() {
  return (
    <AdminPage title="Users" titleAs="p">
      <StaffGate kind="accountNotFound" />
    </AdminPage>
  );
}
