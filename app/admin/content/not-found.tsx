import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';

export const metadata: Metadata = { title: 'Page not found', robots: { index: false } };

/** An address under site content that isn't one of its eight items (F15 design D L458). */
export default function ContentItemNotFound() {
  return (
    <AdminPage title="Site content" titleAs="p">
      <StaffGate kind="contentItemNotFound" />
    </AdminPage>
  );
}
