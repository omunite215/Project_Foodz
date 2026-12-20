'use server';

import { userAction } from '@/server/action';
import {
  attachPictureInput,
  autosaveInput,
  discardInput,
  itemInput,
  publishInput,
  restoreInput,
  versionInput,
} from './schema';
import {
  attachSharingPicture,
  autosaveItem,
  discardChanges,
  getContentHistory,
  getContentItem,
  getContentList,
  getContentVersion,
  publishItem,
  READ_ONLY_WORDS,
  restoreVersion,
} from './service';

/*
 * Site content's Server Actions (F15 brief §5). Each names its permission, so KITCHEN, SUPPORT,
 * customers and partners get 403, guests 401, staff without two-factor TWO_FACTOR_REQUIRED and
 * the demo admin "Read-only in the demo" on every write. The service checks again (legal pages
 * need `publish-legal` and a code) and the database's definer functions refuse everyone else.
 */

const READ = { content: ['read'] } as const;
const UPDATE = { content: ['update'] } as const;
const PUBLISH = { content: ['publish'] } as const;

export const contentListAction = userAction
  .metadata({ name: 'content.list', rateLimit: 'content.read', permission: READ, write: false })
  .action(({ ctx }) => getContentList(ctx.actor));

export const contentItemAction = userAction
  .metadata({ name: 'content.item', rateLimit: 'content.read', permission: READ, write: false })
  .inputSchema(itemInput)
  .action(({ parsedInput, ctx }) => getContentItem(ctx.actor, parsedInput));

export const contentHistoryAction = userAction
  .metadata({ name: 'content.history', rateLimit: 'content.read', permission: READ, write: false })
  .inputSchema(itemInput)
  .action(({ parsedInput, ctx }) => getContentHistory(ctx.actor, parsedInput));

export const contentVersionAction = userAction
  .metadata({ name: 'content.version', rateLimit: 'content.read', permission: READ, write: false })
  .inputSchema(versionInput)
  .action(({ parsedInput, ctx }) => getContentVersion(ctx.actor, parsedInput));

export const autosaveItemAction = userAction
  .metadata({
    name: 'content.autosave',
    rateLimit: 'content.autosave',
    permission: UPDATE,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(autosaveInput)
  .action(({ parsedInput, ctx }) => autosaveItem(ctx.actor, parsedInput));

export const publishItemAction = userAction
  .metadata({
    name: 'content.publish',
    rateLimit: 'content.publish',
    permission: PUBLISH,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(publishInput)
  .action(({ parsedInput, ctx }) => publishItem(ctx.actor, parsedInput));

export const discardChangesAction = userAction
  .metadata({
    name: 'content.discard',
    rateLimit: 'content.write',
    permission: UPDATE,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(discardInput)
  .action(({ parsedInput, ctx }) => discardChanges(ctx.actor, parsedInput));

export const restoreVersionAction = userAction
  .metadata({
    name: 'content.restore',
    rateLimit: 'content.write',
    permission: UPDATE,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(restoreInput)
  .action(({ parsedInput, ctx }) => restoreVersion(ctx.actor, parsedInput));

export const attachSharingPictureAction = userAction
  .metadata({
    name: 'content.attach-picture',
    rateLimit: 'content.write',
    permission: UPDATE,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(attachPictureInput)
  .action(({ parsedInput, ctx }) => attachSharingPicture(ctx.actor, parsedInput));
