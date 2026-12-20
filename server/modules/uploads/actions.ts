'use server';

import { userAction } from '@/server/action';
import { requirePermission } from '@/server/auth/session';
import { forbidden } from '@/server/errors';
import { cropMenuPhotoInput } from '@/server/modules/dishes/schema';
import { REFUSALS } from '@/server/modules/dishes/text';
import { enforceRateLimit } from '@/server/security/rate-limit';
import { UPLOAD_POLICIES } from './policy';
import { requestUploadInput, uploadIdInput } from './schema';
import {
  confirmUpload,
  cropMenuPhoto,
  getMenuPhotoStatus,
  getUpload,
  requestUpload,
} from './service';

/** Step 1: permission depends on what the file is for (menu photos need menu rights, ...). */
export const requestUploadAction = userAction
  .metadata({ name: 'uploads.request', rateLimit: 'upload.request' })
  .inputSchema(requestUploadInput)
  .action(async ({ parsedInput, ctx }) => {
    const { permission } = UPLOAD_POLICIES[parsedInput.purpose];
    const actor = permission ? await requirePermission(permission) : ctx.actor;
    // Demo accounts are shared, so they never store files.
    if (actor.isDemo) throw forbidden();
    // F10 (Q6.1): help and report photos also count 30 an hour.
    if (parsedInput.purpose === 'REFUND_PHOTO' || parsedInput.purpose === 'REPORT_PHOTO') {
      await enforceRateLimit('upload.support-photo', `user:${actor.userId}`);
    }
    return requestUpload(actor, parsedInput);
  });

/** Step 2: the file is in place; queue the check. */
export const confirmUploadAction = userAction
  .metadata({ name: 'uploads.confirm', rateLimit: 'upload.request' })
  .inputSchema(uploadIdInput)
  .action(async ({ parsedInput, ctx }) => confirmUpload(ctx.actor, parsedInput));

/** Polled until the upload is ready or rejected. */
export const uploadStatusAction = userAction
  .metadata({ name: 'uploads.status', rateLimit: 'upload.status' })
  .inputSchema(uploadIdInput)
  .action(async ({ parsedInput, ctx }) => getUpload(ctx.actor, parsedInput));

/**
 * F12.5 §6.1: a menu photo polled from the dish form, with the private preview of a photo with a
 * background. Owner only, like any upload.
 */
export const menuPhotoStatusAction = userAction
  .metadata({
    name: 'uploads.menu-photo-status',
    rateLimit: 'upload.status',
    permission: { menu: ['update'] },
    write: false,
  })
  .inputSchema(uploadIdInput)
  .action(async ({ parsedInput, ctx }) => getMenuPhotoStatus(ctx.actor, parsedInput));

/** F12.5 §6.2: "Crop to a circle". Answers the new upload to poll; a second press, the same one. */
export const cropMenuPhotoAction = userAction
  .metadata({
    name: 'uploads.crop-menu-photo',
    rateLimit: 'upload.request',
    permission: { menu: ['update'] },
    demoMessage: REFUSALS.readOnly,
  })
  .inputSchema(cropMenuPhotoInput)
  .action(async ({ parsedInput, ctx }) => cropMenuPhoto(ctx.actor, parsedInput));
