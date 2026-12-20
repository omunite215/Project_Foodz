import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';

export const metadata: Metadata = { title: 'Post not found', robots: { index: false } };

/** An unknown post, or one the demo admin can't read (F13), with a 404. */
export default function PostNotFound() {
  return (
    <AdminPage title="Blog" titleAs="p">
      <StaffGate kind="postNotFound" />
    </AdminPage>
  );
}
