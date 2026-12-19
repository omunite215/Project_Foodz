import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';

export const metadata: Metadata = { title: 'Dish not found' };

/** An unknown or deleted dish (F12.5 design 3.15), with a 404. */
export default function DishNotFound() {
  return (
    <AdminPage title="Menu" titleAs="p">
      <StaffGate kind="dishNotFound" />
    </AdminPage>
  );
}
