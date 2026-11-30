import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { UserActor } from '@/server/auth/session';
import { AppError } from '@/server/errors';
import { getCouponView } from '@/server/modules/coupons/directory';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { CouponPage } from '@/components/promotions/coupon-page';
import { firstParam } from '@/lib/search-params';
import { promotionsAccess, promotionsPageMetadata } from '../../staff-access';

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One read per request; unknown, deleted and store credit all read "not found" (A116.3). */
const loadCoupon = cache(async (actor: UserActor, id: string) => {
  if (!UUID.test(id)) return null;
  try {
    return await getCouponView(actor, id);
  } catch (error) {
    if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
});

const viewOf = (value: string | undefined) =>
  value === 'uses' ? 'uses' : value === 'history' ? 'history' : 'details';

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const access = await promotionsAccess('coupons');
  if (access.kind !== 'allowed') return promotionsPageMetadata('coupons', 'Coupons');
  const coupon = await loadCoupon(access.actor, (await params).id);
  if (!coupon) notFound();
  const view = viewOf(firstParam((await searchParams).view));
  return { title: view === 'details' ? coupon.code : `${coupon.code} ${view}` };
}

/** A coupon (F12 design 6): Details, Uses and History. */
export default async function CouponDetailPage({ params, searchParams }: Props) {
  const access = await promotionsAccess('coupons');
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="couponsNoAccess" />
      </AdminPage>
    );
  }
  const id = (await params).id;
  const coupon = await loadCoupon(access.actor, id);
  if (!coupon) notFound();
  const view = viewOf(firstParam((await searchParams).view));
  return <CouponPage key={`${id}-${view}`} initial={coupon} copied={null} view={view} />;
}
