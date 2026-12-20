import 'server-only';
import { eventType } from 'inngest';
import { z } from 'zod';

/*
 * F12.5's domain events (contract §15). Payloads are ids only; each function reads what it needs
 * itself and acts only if the rows still call for it.
 */

/** "Crop to a circle": the new upload row to fill from its private source (§6.2). */
export const uploadCropRequested = eventType('upload.crop-requested', {
  schema: z.object({ uploadId: z.uuid() }).strict(),
});

/** One crop per new upload, however many times it is asked for. */
export const cropEvent = (uploadId: string) =>
  uploadCropRequested.create({ uploadId }, { id: `upload-crop-${uploadId}` });

/**
 * A hide answered "No, cancel them now" (CP2) and some of its unpaid orders weren't settled
 * inline (Stripe failed, or more than the hide settles at once): they are retried here, 50 to an
 * event. `by` is the staff member who hid the dish; `eventId` the hide, which each step checks
 * still holds.
 */
export const menuUnpaidCancelRequested = eventType('menu.unpaid-cancel-requested', {
  schema: z
    .object({
      dishId: z.uuid(),
      eventId: z.uuid(),
      orderIds: z.array(z.uuid()).min(1).max(50),
      by: z.uuid(),
    })
    .strict(),
});

/** One retry per page of a hide event's orders (from 1), however many times it is asked for. */
export const unpaidCancelEvent = (
  data: { dishId: string; eventId: string; orderIds: string[]; by: string },
  page: number,
) => menuUnpaidCancelRequested.create(data, { id: `menu-unpaid-cancel-${data.eventId}-${page}` });

export const UNPAID_CANCEL_PAGE = 50;
