import type { Metadata } from 'next';
import { cache } from 'react';
import type { UserActor } from '@/server/auth/session';
import { AppError } from '@/server/errors';
import { getUserAccount, getUserHistory } from '@/server/modules/users/directory';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { AccountPage } from '@/components/users/account-page';
import { firstParam } from '@/lib/search-params';
import { usersAccess, usersPageMetadata } from '../../staff-access';

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One read per request, shared by the page and its title; unknown, deleted or unseen is null. */
const loadAccount = cache(async (actor: UserActor, id: string) => {
  if (!UUID.test(id)) return null;
  try {
    return await getUserAccount(actor, id);
  } catch (error) {
    // A94.2, A94.5: SUPPORT on a staff id, a deleted or an unknown account all read "not found".
    if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
});

const viewOf = (value: string | undefined) => (value === 'history' ? 'history' : 'overview');

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const access = await usersAccess();
  if (access.kind !== 'allowed') return usersPageMetadata('Users');
  const account = await loadAccount(access.actor, (await params).id);
  if (!account) return { title: 'Account not found' };
  // A87.1: never a name in the tab.
  const history = viewOf(firstParam((await searchParams).view)) === 'history';
  return { title: history ? `${account.titleWords} history` : account.titleWords };
}

/** One account (F11 design 2): the account as the viewer may read it, in the first HTML. */
export default async function UserAccountPage({ params, searchParams }: Props) {
  const access = await usersAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="usersNoAccess" />
      </AdminPage>
    );
  }
  const id = (await params).id;
  const account = await loadAccount(access.actor, id);
  if (!account) {
    return (
      <AdminPage title="Users">
        <StaffGate kind="accountNotFound" />
      </AdminPage>
    );
  }
  const view = viewOf(firstParam((await searchParams).view));
  const history =
    view === 'history'
      ? await getUserHistory(access.actor, { userId: id }).catch(() => null)
      : null;
  return <AccountPage initial={account} view={view} history={history} />;
}
