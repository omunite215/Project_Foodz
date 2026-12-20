'use server';

import { userAction } from '@/server/action';
import { saveTagInput, tagIdInput } from './schema';
import { deleteTag, getTagsPage, READ_ONLY_WORDS, saveTag } from './service';

/* The blog's tags (F13 A150): listed for the blog's staff, changed by CONTENT_EDITOR and ADMIN. */

export const tagsListAction = userAction
  .metadata({
    name: 'blog.tags',
    rateLimit: 'blog.read',
    permission: { blog: ['read'] },
    write: false,
  })
  .action(({ ctx }) => getTagsPage(ctx.actor));

export const saveTagAction = userAction
  .metadata({
    name: 'blog.save-tag',
    rateLimit: 'blog.tag',
    permission: { blog: ['update'] },
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(saveTagInput)
  .action(({ parsedInput, ctx }) => saveTag(ctx.actor, parsedInput));

export const deleteTagAction = userAction
  .metadata({
    name: 'blog.delete-tag',
    rateLimit: 'blog.tag',
    permission: { blog: ['delete'] },
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(tagIdInput)
  .action(({ parsedInput, ctx }) => deleteTag(ctx.actor, parsedInput));
