import type { Metadata } from 'next';
import { AppError } from '@/server/errors';
import { getMessagesPage } from '@/server/modules/contact/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { MessagesList } from '@/components/inbox/messages-list';
import { messagesQueryFrom } from '@/lib/admin/messages-url';
import { inboxAccess, inboxPageMetadata } from '../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function generateMetadata(): Promise<Metadata> {
  return inboxPageMetadata('messages', 'Messages');
}

/**
 * The staff inbox (F14 design 2): the first page in the HTML, read from the address leniently.
 * Roles without the inbox get the gate and no message data.
 */
export default async function MessagesPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await inboxAccess('messages');
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="messagesNoAccess" />
      </AdminPage>
    );
  }
  const query = messagesQueryFrom(await searchParams);
  const initial = await getMessagesPage(access.actor, query).catch(async (error: unknown) => {
    // Too many reads this hour: the list shows without the search.
    if (!(error instanceof AppError) || error.code !== 'RATE_LIMITED' || !query.q) throw error;
    return getMessagesPage(access.actor, { ...query, q: '' });
  });
  return <MessagesList initial={initial} />;
}
