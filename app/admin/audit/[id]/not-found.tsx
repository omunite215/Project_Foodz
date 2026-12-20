import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';

export const metadata: Metadata = { title: 'Entry not found' };

/** Every entry that can't be shown (F18 §4.5), with one 404. */
export default function AuditEntryNotFound() {
  return (
    <AdminPage title="Audit log" titleAs="p">
      <StaffGate kind="entryNotFound" />
    </AdminPage>
  );
}
