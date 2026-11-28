import type { Metadata } from 'next';
import { getSupportQueue } from '@/server/modules/support/queue';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { SupportQueue } from '@/components/support/staff/queue/support-queue';
import { queueQueryFromSearch } from '@/lib/admin/support-text';
import { supportAccess, supportPageMetadata } from '../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function generateMetadata(): Promise<Metadata> {
  return supportPageMetadata('Support');
}

/**
 * The support queue (F10 design 3.3): the first page in the HTML, read from the address
 * leniently. KITCHEN and CONTENT_EDITOR get the no-access page; customers and couriers the
 * layout's 404; staff without two-factor its gate.
 */
export default async function SupportPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await supportAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="supportNoAccess" />
      </AdminPage>
    );
  }
  const initial = await getSupportQueue(access.actor, queueQueryFromSearch(await searchParams));
  return <SupportQueue initial={initial} />;
}
