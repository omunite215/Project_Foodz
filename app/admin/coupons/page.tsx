import type { Metadata } from 'next';
import { AppError } from '@/server/errors';
import { limitedRead } from '@/server/limit-key';
import { getCouponsPage } from '@/server/modules/coupons/directory';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { CouponsList } from '@/components/promotions/coupons-list';
import { couponsQueryFrom } from '@/lib/admin/promotions-url';
import { promotionsAccess, promotionsPageMetadata } from '../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function generateMetadata(): Promise<Metadata> {
  return promotionsPageMetadata('coupons', 'Coupons');
}

/**
 * The coupon list (F12 design 5, A111): the first page in the HTML, read from the address
 * leniently. KITCHEN and CONTENT_EDITOR get the no-access page with no coupon data (A118).
 */
export default async function CouponsPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await promotionsAccess('coupons');
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="couponsNoAccess" />
      </AdminPage>
    );
  }
  const query = couponsQueryFrom(await searchParams);
  let initial;
  let notice: string | null = null;
  try {
    // A search in the address counts against the list's own read limit (F12.5 L1).
    initial = await (query.q
      ? limitedRead('coupon.read', access.actor, () => getCouponsPage(access.actor, query))
      : getCouponsPage(access.actor, query));
  } catch (error) {
    // Too many reads: the list shows without the search, with the real wait.
    if (!(error instanceof AppError) || error.code !== 'RATE_LIMITED' || !query.q) throw error;
    initial = await getCouponsPage(access.actor, { ...query, q: '' });
    notice = error.message;
  }
  return <CouponsList initial={initial} serverNotice={notice} />;
}
