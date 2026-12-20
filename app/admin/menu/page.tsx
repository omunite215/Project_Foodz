import type { Metadata } from 'next';
import { AppError } from '@/server/errors';
import { limitedRead } from '@/server/limit-key';
import { getDishesPage } from '@/server/modules/dishes/directory';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { DishesList } from '@/components/menu-admin/dishes-list';
import { menuQueryFrom } from '@/lib/admin/menu-url';
import { menuAccess, menuPageMetadata } from '../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function generateMetadata(): Promise<Metadata> {
  return menuPageMetadata('Menu');
}

/**
 * The menu list (F12.5 design 1, A121): the first page in the HTML, read from the address
 * leniently. KITCHEN and SUPPORT get the gate with no dish data (A139).
 */
export default async function MenuPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await menuAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="menuNoAccess" />
      </AdminPage>
    );
  }
  const query = menuQueryFrom(await searchParams);
  // A search in the address counts against the list's own read limit (F12.5 L1).
  const initial = await (
    query.q
      ? limitedRead('menu.read', access.actor, () => getDishesPage(access.actor, query))
      : getDishesPage(access.actor, query)
  ).catch(async (error: unknown) => {
    // Too many reads this minute: the list shows without the search.
    if (!(error instanceof AppError) || error.code !== 'RATE_LIMITED' || !query.q) throw error;
    return getDishesPage(access.actor, { ...query, q: '' });
  });
  return <DishesList initial={initial} />;
}
