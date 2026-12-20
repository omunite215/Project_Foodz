'use server';

import { userAction } from '@/server/action';
import {
  pauseOrdersInput,
  previewStoreChangeInput,
  resumeOrdersInput,
  saveStoreSectionInput,
} from './schema';
import {
  pauseOrders,
  previewStoreChange,
  resumeOrders,
  saveStoreSection,
  storeSettings,
} from './service';

/*
 * F18 §0.1: the store settings' Server Actions. Each names its permission (ADMIN only), so
 * KITCHEN, SUPPORT and CONTENT_EDITOR get 403, staff without two-factor TWO_FACTOR_REQUIRED, and
 * the demo admin "Read-only in the demo." on every write. The services and the database
 * functions check again.
 */

const DEMO = 'Read-only in the demo.';

export const storeSettingsAction = userAction
  .metadata({
    name: 'settings.read',
    rateLimit: 'settings.read',
    permission: { settings: ['read'] },
    write: false,
  })
  .action(({ ctx }) => storeSettings(ctx.actor));

export const previewStoreChangeAction = userAction
  .metadata({
    name: 'settings.preview',
    rateLimit: 'settings.preview',
    permission: { settings: ['update'] },
    write: true,
    demoMessage: DEMO,
  })
  .inputSchema(previewStoreChangeInput)
  .action(({ parsedInput, ctx }) => previewStoreChange(ctx.actor, parsedInput));

export const saveStoreSectionAction = userAction
  .metadata({
    name: 'settings.save',
    rateLimit: 'settings.write',
    permission: { settings: ['update'] },
    write: true,
    demoMessage: DEMO,
  })
  .inputSchema(saveStoreSectionInput)
  .action(({ parsedInput, ctx }) => saveStoreSection(ctx.actor, parsedInput));

export const pauseOrdersAction = userAction
  .metadata({
    name: 'orders.pause',
    rateLimit: 'orders.pause',
    permission: { settings: ['pause'] },
    write: true,
    demoMessage: DEMO,
  })
  .inputSchema(pauseOrdersInput)
  .action(({ parsedInput, ctx }) => pauseOrders(ctx.actor, parsedInput));

export const resumeOrdersAction = userAction
  .metadata({
    name: 'orders.resume',
    rateLimit: 'orders.pause',
    permission: { settings: ['pause'] },
    write: true,
    demoMessage: DEMO,
  })
  .inputSchema(resumeOrdersInput)
  .action(({ parsedInput, ctx }) => resumeOrders(ctx.actor, parsedInput));
