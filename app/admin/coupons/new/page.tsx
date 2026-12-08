import type { Metadata } from 'next';
import { AppError } from '@/server/errors';
import { getCouponView } from '@/server/modules/coupons/directory';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { CouponPage } from '@/components/promotions/coupon-page';
import { couponValuesFrom } from '@/lib/admin/coupon-form';
import { firstParam } from '@/lib/search-params';
import { promotionsAccess, promotionsPageMetadata } from '../../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function generateMetadata(): Promise<Metadata> {
  return promotionsPageMetadata('coupons', 'New coupon', { adminOnly: true });
}

/**
 * A new coupon (F12 design 6.1, A112). `?from=<uuid>` copies a coupon's terms with an empty code
 * (A112.7). Only ADMIN creates; SUPPORT and the demo admin see the gate's words in the editor.
 */
export default async function NewCouponPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await promotionsAccess('coupons');
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="couponsNoAccess" />
      </AdminPage>
    );
  }
  // SUPPORT reads coupons but doesn't create them: back to the list it can read (N4).
  if (access.shell.user.role !== 'admin') {
    return (
      <AdminPage>
        <StaffGate kind="couponCreateNoAccess" />
      </AdminPage>
    );
  }
  const from = firstParam((await searchParams).from);
  let copied = null;
  if (from && UUID.test(from)) {
    const source = await getCouponView(access.actor, from).catch((error: unknown) => {
      if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
      throw error;
    });
    if (source) {
      copied = {
        values: couponValuesFrom(source.terms, 'duplicate'),
        words: `Copied from ${source.code}. Give it a new code.`,
      };
    }
  }
  return <CouponPage initial={null} copied={copied} view="details" />;
}
