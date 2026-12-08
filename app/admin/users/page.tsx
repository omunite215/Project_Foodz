import type { Metadata } from 'next';
import { AppError } from '@/server/errors';
import { getUsersPage } from '@/server/modules/users/directory';
import { usersQueryFromSearch } from '@/server/modules/users/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { UsersList } from '@/components/users/users-list';
import { usersAccess, usersPageMetadata } from '../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function generateMetadata(): Promise<Metadata> {
  return usersPageMetadata('Users');
}

/**
 * The user list (F11 design 1, A86): the first page in the HTML, read from the address
 * leniently. KITCHEN and CONTENT_EDITOR get the no-access page with no account data (A100.2);
 * customers and couriers never reach here (the layout's 404).
 */
export default async function UsersPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await usersAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="usersNoAccess" />
      </AdminPage>
    );
  }
  const query = usersQueryFromSearch(await searchParams);
  let initial;
  let notice: string | null = null;
  try {
    initial = await getUsersPage(access.actor, query);
  } catch (error) {
    // Y5: too many searches this hour. The list shows without the search, with the real wait.
    if (!(error instanceof AppError) || error.code !== 'RATE_LIMITED' || !query.q) throw error;
    initial = await getUsersPage(access.actor, { ...query, q: '' });
    notice = error.message;
  }
  return <UsersList initial={initial} serverNotice={notice} />;
}
