import 'server-only';
import { failReplyStep, sendReplyStep } from '@/server/modules/contact/service';
import { inngest } from '../client';
import { contactReplyCancelled, contactReplyToSend } from '../inbox-events';

/** §9.4: wait out the undo window, then email the reply; after the last retry it is FAILED. */
export const contactReplySend = inngest.createFunction(
  {
    id: 'contact-reply-send',
    triggers: [contactReplyToSend],
    cancelOn: [{ event: contactReplyCancelled, match: 'data.replyId' }],
    concurrency: { key: 'event.data.replyId', limit: 1 },
    retries: 5,
    onFailure: async ({ event, step }) => {
      await step.run('mark the reply failed', () =>
        failReplyStep(event.data.event.data.replyId, 'send-failed'),
      );
    },
  },
  async ({ event, step }) => {
    await step.sleepUntil('wait out the undo window', new Date(event.data.sendAfter));
    return step.run('send', () => sendReplyStep(event.data.replyId));
  },
);
