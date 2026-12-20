import type { Metadata } from 'next';
import { cache } from 'react';
import { getActor } from '@/server/auth/session';
import { getMessage } from '@/server/modules/contact/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { MessagePage } from '@/components/inbox/message-page';
import { inboxAccess, inboxPageMetadata } from '../../staff-access';

type Params = Promise<{ id: string }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One read per request, shared by the page and its title. */
const loadMessage = cache(async (messageId: string) => {
  if (!UUID.test(messageId)) return null;
  const actor = await getActor();
  if (actor.kind !== 'user') return null;
  return getMessage(actor, { messageId }).catch(() => null);
});

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const access = await inboxAccess('messages');
  if (access.kind !== 'allowed') return inboxPageMetadata('messages', 'Messages');
  const view = await loadMessage((await params).id);
  // The number, never the sender's name, in the tab.
  return inboxPageMetadata('messages', view ? `Message ${view.number}` : 'Message not found');
}

/**
 * One message (F14 design 3): the conversation, the notes and the history as the viewer may
 * read them, in the first HTML. Roles without the inbox get the gate; an unknown id not found.
 */
export default async function MessageDetailPage({ params }: { params: Params }) {
  const access = await inboxAccess('messages');
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="messagesNoAccess" />
      </AdminPage>
    );
  }
  const view = await loadMessage((await params).id);
  if (!view) {
    return (
      <AdminPage title="Messages">
        <StaffGate kind="messageNotFound" />
      </AdminPage>
    );
  }
  return <MessagePage initial={view} />;
}
