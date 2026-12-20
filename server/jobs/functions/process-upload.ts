import 'server-only';
import { processUpload } from '@/server/modules/uploads/service';
import { inngest, uploadReceived } from '../client';

/**
 * Image work is CPU-heavy: one budget of 4 for checking uploads and cropping menu photos
 * together, so a burst of either can't starve everything else.
 */
export const IMAGE_WORK = { limit: 4, key: '"image-work"', scope: 'env' } as const;

export const processUploadJob = inngest.createFunction(
  {
    id: 'process-upload',
    triggers: [uploadReceived],
    retries: 3,
    concurrency: IMAGE_WORK,
  },
  async ({ event, step }) => step.run('check and store', () => processUpload(event.data.uploadId)),
);
