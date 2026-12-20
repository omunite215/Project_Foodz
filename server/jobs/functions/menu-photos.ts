import 'server-only';
import {
  cleanUpMenuPhotos,
  cleanUpStaffImages,
  failCircleCrop,
  makeCircleCrop,
} from '@/server/modules/uploads/service';
import { inngest } from '../client';
import { uploadCropRequested } from '../menu-events';
import { IMAGE_WORK } from './process-upload';

/** F12.5 §6.2: the circle cut from a photo with a background, public once made. */
export const cropMenuPhotoJob = inngest.createFunction(
  {
    id: 'crop-menu-photo',
    triggers: [uploadCropRequested],
    retries: 3,
    concurrency: IMAGE_WORK,
    onFailure: async ({ event, step }) => {
      await step.run('mark the crop failed', () => failCircleCrop(event.data.event.data.uploadId));
    },
  },
  async ({ event, step }) => step.run('crop and store', () => makeCircleCrop(event.data.uploadId)),
);

/**
 * F12.5 §6.5: daily, the files of long-removed photos and of menu photos never attached; F15 I3
 * adds staff images.
 */
export const menuPhotoCleanup = inngest.createFunction(
  {
    id: 'menu-photo-cleanup',
    triggers: [{ cron: 'TZ=America/New_York 50 3 * * *' }],
    retries: 1,
  },
  async ({ step }) => {
    const menu = await step.run('delete old menu photo files', () => cleanUpMenuPhotos());
    // F15 I3: blog covers and site pictures never used, a day on.
    const staff = await step.run('delete unused blog covers and site pictures', () =>
      cleanUpStaffImages(),
    );
    return { menu, staff };
  },
);
