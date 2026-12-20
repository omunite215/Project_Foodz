'use server';

import { userAction } from '@/server/action';
import {
  featurePostInput,
  postIdInput,
  postsQueryInput,
  savePostInput,
  schedulePostInput,
  unpublishPostInput,
  versionedPostInput,
} from './schema';
import {
  cancelSchedule,
  deletePostDraft,
  featurePost,
  getEditorContext,
  getPostEditor,
  getPostsPage,
  publishPost,
  READ_ONLY_WORDS,
  republishPost,
  restoreDeletedPost,
  savePost,
  schedulePost,
  unpublishPost,
} from './service';

/*
 * The blog's Server Actions (F13 brief §5). Each names its permission, so KITCHEN, SUPPORT,
 * customers and partners get 403, guests 401, staff without two-factor TWO_FACTOR_REQUIRED and
 * the demo admin "Read-only in the demo" on every write. The service checks again and the
 * database's policies refuse every other writer.
 */

const READ = { blog: ['read'] } as const;
const UPDATE = { blog: ['update'] } as const;
const PUBLISH = { blog: ['publish'] } as const;
const DELETE = { blog: ['delete'] } as const;

export const postsListAction = userAction
  .metadata({ name: 'blog.posts', rateLimit: 'blog.read', permission: READ, write: false })
  .inputSchema(postsQueryInput)
  .action(({ parsedInput, ctx }) => getPostsPage(ctx.actor, parsedInput));

export const postAction = userAction
  .metadata({ name: 'blog.post', rateLimit: 'blog.read', permission: READ, write: false })
  .inputSchema(postIdInput)
  .action(({ parsedInput, ctx }) => getPostEditor(ctx.actor, parsedInput));

export const editorContextAction = userAction
  .metadata({ name: 'blog.editor-context', rateLimit: 'blog.read', permission: READ, write: false })
  .action(({ ctx }) => getEditorContext(ctx.actor));

export const savePostAction = userAction
  .metadata({
    name: 'blog.save',
    rateLimit: 'blog.autosave',
    permission: UPDATE,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(savePostInput)
  .action(({ parsedInput, ctx }) => savePost(ctx.actor, parsedInput));

export const publishPostAction = userAction
  .metadata({
    name: 'blog.publish',
    rateLimit: 'blog.publish',
    permission: PUBLISH,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(versionedPostInput)
  .action(({ parsedInput, ctx }) => publishPost(ctx.actor, parsedInput));

export const republishPostAction = userAction
  .metadata({
    name: 'blog.republish',
    rateLimit: 'blog.publish',
    permission: PUBLISH,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(versionedPostInput)
  .action(({ parsedInput, ctx }) => republishPost(ctx.actor, parsedInput));

export const schedulePostAction = userAction
  .metadata({
    name: 'blog.schedule',
    rateLimit: 'blog.write',
    permission: PUBLISH,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(schedulePostInput)
  .action(({ parsedInput, ctx }) => schedulePost(ctx.actor, parsedInput));

export const cancelScheduleAction = userAction
  .metadata({
    name: 'blog.cancel-schedule',
    rateLimit: 'blog.write',
    permission: PUBLISH,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(versionedPostInput)
  .action(({ parsedInput, ctx }) => cancelSchedule(ctx.actor, parsedInput));

/** The `blog.unpublish` limit is taken in the service, which alerts at the 5th in an hour. */
export const unpublishPostAction = userAction
  .metadata({
    name: 'blog.unpublish',
    rateLimit: 'blog.write',
    permission: PUBLISH,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(unpublishPostInput)
  .action(({ parsedInput, ctx }) => unpublishPost(ctx.actor, parsedInput));

export const featurePostAction = userAction
  .metadata({
    name: 'blog.feature',
    rateLimit: 'blog.write',
    permission: PUBLISH,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(featurePostInput)
  .action(({ parsedInput, ctx }) => featurePost(ctx.actor, parsedInput));

export const deletePostDraftAction = userAction
  .metadata({
    name: 'blog.delete',
    rateLimit: 'blog.delete',
    permission: DELETE,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(versionedPostInput)
  .action(({ parsedInput, ctx }) => deletePostDraft(ctx.actor, parsedInput));

export const restoreDeletedPostAction = userAction
  .metadata({
    name: 'blog.restore',
    rateLimit: 'blog.write',
    permission: DELETE,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(postIdInput)
  .action(({ parsedInput, ctx }) => restoreDeletedPost(ctx.actor, parsedInput));
