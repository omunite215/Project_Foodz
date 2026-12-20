import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';

export const metadata: Metadata = { title: 'Coupon not found' };

/** An unknown or deleted coupon, or a store credit's id (F12 design 6.1), with a 404. */
export default function CouponNotFound() {
  return (
    <AdminPage title="Coupons" titleAs="p">
      <StaffGate kind="couponNotFound" />
    </AdminPage>
  );
}
