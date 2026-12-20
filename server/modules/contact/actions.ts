'use server';

import { userAction } from '@/server/action';
import {
  addNote,
  assignableStaff,
  assignMessage,
  closeMessage,
  getMessage,
  getMessagesPage,
  markSpam,
  notSpam,
  READ_ONLY_WORDS,
  releaseMessage,
  reopenMessage,
  replyMessage,
  retryReply,
  takeMessage,
  undoReply,
} from './service';
import {
  assignMessageInput,
  closeMessageInput,
  messageIdInput,
  messagesQueryInput,
  noteInput,
  releaseMessageInput,
  replyMessageInput,
  retryReplyInput,
  takeMessageInput,
  undoReplyInput,
  versionedMessageInput,
} from './schema';

/*
 * The staff inbox's actions (brief §5.2). Support and admin only; the demo admin reads the sample
 * messages and is refused every write in words. The service and the definer functions re-check.
 */

const read = { contact: ['read'] } as const;
const update = { contact: ['update'] } as const;
const writes = { write: true, demoMessage: READ_ONLY_WORDS } as const;

export const messagesListAction = userAction
  .metadata({ name: 'contact.list', rateLimit: 'contact.read', permission: read, write: false })
  .inputSchema(messagesQueryInput)
  .action(async ({ parsedInput, ctx }) => getMessagesPage(ctx.actor, parsedInput));

export const messageViewAction = userAction
  .metadata({ name: 'contact.view', rateLimit: 'contact.read', permission: read, write: false })
  .inputSchema(messageIdInput)
  .action(async ({ parsedInput, ctx }) => getMessage(ctx.actor, parsedInput));

export const inboxStaffAction = userAction
  .metadata({
    name: 'contact.staff',
    rateLimit: 'contact.read',
    permission: { contact: ['assign'] },
    write: false,
  })
  .action(async ({ ctx }) => assignableStaff(ctx.actor));

export const takeMessageAction = userAction
  .metadata({ name: 'contact.take', rateLimit: 'contact.write', permission: update, ...writes })
  .inputSchema(takeMessageInput)
  .action(async ({ parsedInput, ctx }) => takeMessage(ctx.actor, parsedInput));

export const releaseMessageAction = userAction
  .metadata({ name: 'contact.release', rateLimit: 'contact.write', permission: update, ...writes })
  .inputSchema(releaseMessageInput)
  .action(async ({ parsedInput, ctx }) => releaseMessage(ctx.actor, parsedInput));

export const assignMessageAction = userAction
  .metadata({
    name: 'contact.assign',
    rateLimit: 'contact.write',
    permission: { contact: ['assign'] },
    ...writes,
  })
  .inputSchema(assignMessageInput)
  .action(async ({ parsedInput, ctx }) => assignMessage(ctx.actor, parsedInput));

export const replyMessageAction = userAction
  .metadata({ name: 'contact.reply', rateLimit: 'contact.reply', permission: update, ...writes })
  .inputSchema(replyMessageInput)
  .action(async ({ parsedInput, ctx }) => replyMessage(ctx.actor, parsedInput));

export const undoReplyAction = userAction
  .metadata({ name: 'contact.undo', rateLimit: 'contact.write', permission: update, ...writes })
  .inputSchema(undoReplyInput)
  .action(async ({ parsedInput, ctx }) => undoReply(ctx.actor, parsedInput));

export const retryReplyAction = userAction
  .metadata({ name: 'contact.retry', rateLimit: 'contact.reply', permission: update, ...writes })
  .inputSchema(retryReplyInput)
  .action(async ({ parsedInput, ctx }) => retryReply(ctx.actor, parsedInput));

export const addNoteAction = userAction
  .metadata({ name: 'contact.note', rateLimit: 'contact.write', permission: update, ...writes })
  .inputSchema(noteInput)
  .action(async ({ parsedInput, ctx }) => addNote(ctx.actor, parsedInput));

export const closeMessageAction = userAction
  .metadata({ name: 'contact.close', rateLimit: 'contact.write', permission: update, ...writes })
  .inputSchema(closeMessageInput)
  .action(async ({ parsedInput, ctx }) => closeMessage(ctx.actor, parsedInput));

export const reopenMessageAction = userAction
  .metadata({ name: 'contact.reopen', rateLimit: 'contact.write', permission: update, ...writes })
  .inputSchema(versionedMessageInput)
  .action(async ({ parsedInput, ctx }) => reopenMessage(ctx.actor, parsedInput));

export const spamMessageAction = userAction
  .metadata({ name: 'contact.spam', rateLimit: 'contact.write', permission: update, ...writes })
  .inputSchema(versionedMessageInput)
  .action(async ({ parsedInput, ctx }) => markSpam(ctx.actor, parsedInput));

export const notSpamMessageAction = userAction
  .metadata({ name: 'contact.not-spam', rateLimit: 'contact.write', permission: update, ...writes })
  .inputSchema(versionedMessageInput)
  .action(async ({ parsedInput, ctx }) => notSpam(ctx.actor, parsedInput));
