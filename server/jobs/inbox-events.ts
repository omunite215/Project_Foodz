import 'server-only';
import { eventType } from 'inngest';
import { z } from 'zod';

/*
 * F14's domain events. Payloads carry ids and instants only: never a message, a reply or an
 * address. The send step reads what it needs itself, and checks the reply's state first.
 */

/** A reply waits out its undo window, then is emailed once (§9.4). */
export const contactReplyToSend = eventType('contact.reply-to-send', {
  schema: z
    .object({
      replyId: z.uuid(),
      messageId: z.uuid(),
      attempt: z.number().int().min(0),
      sendAfter: z.iso.datetime(),
    })
    .strict(),
});

/** Undo inside the window: the waiting send stops. */
export const contactReplyCancelled = eventType('contact.reply-cancelled', {
  schema: z.object({ replyId: z.uuid() }).strict(),
});
