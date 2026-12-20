import { z } from 'zod';
import { ACCEPTED_IMAGE_TYPES, UPLOAD_PURPOSES } from './policy';

export const requestUploadInput = z
  .object({
    purpose: z.enum(UPLOAD_PURPOSES),
    contentType: z.enum(ACCEPTED_IMAGE_TYPES),
    /** Checked again against the purpose's own limit. */
    sizeBytes: z
      .int()
      .min(1)
      .max(10 * 1024 * 1024),
  })
  .strict();

export const uploadIdInput = z.object({ uploadId: z.uuid() }).strict();

/**
 * Why the check refused a file (F6 design 4.4), so the form can pick its message without
 * reading text: over the purpose's limit, not an accepted image type, or unreadable (a
 * disguised file, a decompression bomb). `NOT_RECEIVED`: the file never arrived. `TOO_SMALL`
 * (F12.5 H4.2): a menu photo under 600 px on its short side, with its size kept.
 */
export const UPLOAD_REJECT_CODES = [
  'TOO_LARGE',
  'BAD_TYPE',
  'UNREADABLE',
  'NOT_RECEIVED',
  'TOO_SMALL',
] as const;
export type UploadRejectCode = (typeof UPLOAD_REJECT_CODES)[number];

/**
 * What `uploadStatusAction` answers (owner only). The browser polls while `CHECKING`; a READY
 * private file comes with a fresh 5-minute link each time. An upload that is gone (unsent for
 * 24 hours, replaced, withdrawn) answers `NOT_FOUND`.
 */
export type UploadStatusView =
  | { uploadId: string; status: 'CHECKING' }
  | {
      uploadId: string;
      status: 'READY';
      url: string;
      expiresAt: string | null;
      /** MENU_IMAGE only (F12.5 §6.1). */
      width?: number;
      height?: number;
      /** Short side under 832 px: "It may look soft on large screens." */
      soft?: boolean;
      shape?: 'cutout' | 'circle';
    }
  | {
      uploadId: string;
      status: 'REJECTED';
      code: UploadRejectCode;
      reason: string;
      /** TOO_SMALL only. */
      width?: number;
      height?: number;
    };

/**
 * F12.5 (A130.3): a menu photo with a background. Staff see it through a 5-minute link; it is
 * never public and never usable in a save until it is cropped to a circle.
 */
export interface NotCutOutView {
  uploadId: string;
  status: 'NOT_CUT_OUT';
  previewUrl: string;
  expiresAt: string;
  width: number;
  height: number;
  soft: boolean;
  /** "This photo has a background. Crop it to a circle, or remove it." */
  words: string;
}

/** What `menuPhotoStatusAction` answers: every state of a menu photo (F12.5 §6.1). */
export type MenuPhotoStatusView = UploadStatusView | NotCutOutView;
