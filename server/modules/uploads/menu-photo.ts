/*
 * The menu photo rules with no I/O (F12.5 §6): how big a photo must be, where a photo with a
 * background waits, which source may be cropped to a circle, and when the daily cleanup may let
 * a file go.
 */

/** Under this on the short side a menu photo is refused as TOO_SMALL (H4.2). */
export const MENU_PHOTO_SHORT_SIDE_MIN = 600;
/** Under this it is kept, but "may look soft on large screens" (A130.2). */
export const MENU_PHOTO_SHORT_SIDE_SOFT = 832;

export const shortSideOf = (width: number, height: number) => Math.min(width, height);

export type MenuPhotoSize = 'too-small' | 'soft' | 'sharp';

export function menuPhotoSize(width: number, height: number): MenuPhotoSize {
  const side = shortSideOf(width, height);
  if (side < MENU_PHOTO_SHORT_SIDE_MIN) return 'too-small';
  return side < MENU_PHOTO_SHORT_SIDE_SOFT ? 'soft' : 'sharp';
}

export const isSoft = (width: number, height: number) => menuPhotoSize(width, height) === 'soft';

/**
 * A photo with a background, re-encoded and stripped of metadata, in the private bucket: staff
 * see it through a short link and never on the plate (A130.3).
 */
export const menuSourceKey = (uploadId: string) => `menu-image-source/${uploadId}.webp`;

export const MENU_PHOTO_WORDS = {
  tooSmall: 'Photos need at least 600 px on the short side to stay sharp on a phone.',
  notCutOut: 'This photo has a background. Dish photos are cut-outs that sit on our round plate.',
  cropFailed: "We couldn't crop that photo. Upload it again.",
} as const;

const HOUR_MS = 3_600_000;

/** A photo is usable in a save, and croppable, for a day after it was uploaded (A130.1). */
export const MENU_UPLOAD_FRESH_MS = 24 * HOUR_MS;
/** A removed photo can be put back for 30 days; its file goes after that (A130.5). */
export const MENU_PHOTO_KEEP_MS = 30 * 24 * HOUR_MS;
export const MENU_CLEANUP_BATCH = 100;

export interface CropSourceFacts {
  ownerId: string;
  purpose: string;
  status: string;
  createdAt: Date;
}

/**
 * §6.2: the actor's own menu photo with a background, from the last 24 hours. Anything else
 * answers NOT_FOUND, so nobody learns whether someone else's upload exists.
 */
export const croppable = (source: CropSourceFacts | null, actorId: string, now: Date) =>
  source !== null &&
  source.ownerId === actorId &&
  source.purpose === 'MENU_IMAGE' &&
  source.status === 'NOT_CUT_OUT' &&
  now.getTime() - source.createdAt.getTime() < MENU_UPLOAD_FRESH_MS;

/** §6.5: the instants before which the daily cleanup may delete files. */
export const cleanupCutoffs = (now: Date) => ({
  removedBefore: new Date(now.getTime() - MENU_PHOTO_KEEP_MS),
  uploadedBefore: new Date(now.getTime() - MENU_UPLOAD_FRESH_MS),
});
