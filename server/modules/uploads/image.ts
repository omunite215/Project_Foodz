import 'server-only';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { ACCEPTED_IMAGE_TYPES } from './policy';
import type { UploadRejectCode } from './schema';

export type CheckedImage =
  | { ok: true; data: Buffer; width: number; height: number }
  | { ok: false; code: UploadRejectCode; reason: string };

/** Refuses images that would decode to more pixels than this (decompression bombs). */
const MAX_INPUT_PIXELS = 40_000_000;

/**
 * Decides what a file really is from its bytes (never its name or declared type), then
 * re-encodes accepted images to WebP. Re-encoding drops every bit of metadata, including EXIF
 * GPS positions in phone photos, and anything hidden after the image data.
 */
export async function checkAndReencode(input: Buffer, maxDimension: number): Promise<CheckedImage> {
  const type = await fileTypeFromBuffer(input);
  if (!type || !(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(type.mime)) {
    return {
      ok: false,
      code: 'BAD_TYPE',
      reason: 'Only JPEG, PNG, WebP and AVIF images are accepted.',
    };
  }

  try {
    const { data, info } = await sharp(input, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
      animated: false,
    })
      .rotate() // apply the camera orientation before the orientation tag is dropped
      .resize({
        width: maxDimension,
        height: maxDimension,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { ok: true, data, width: info.width, height: info.height };
  } catch {
    return {
      ok: false,
      code: 'UNREADABLE',
      reason: 'The image could not be read. Try a different file.',
    };
  }
}

// ------------------------------------------------------------------ menu photos (F12.5 §6.1)

/** Under this on the short side a menu photo is refused as TOO_SMALL (H4.2). */
export const MENU_PHOTO_SHORT_SIDE_MIN = 600;
/** Under this it is kept, but "may look soft on large screens" (A130.2). */
export const MENU_PHOTO_SHORT_SIDE_SOFT = 832;

export const shortSideOf = (width: number, height: number) => Math.min(width, height);

/** A corner counts as see-through when its mean alpha is under this (of 255). */
const CORNER_ALPHA_MAX = 16;

/**
 * A cut-out (A130.3): the image has an alpha channel and each of its four corner squares (4% of
 * the short side, at least 8 px) is almost fully transparent, so it sits on the plate without a
 * box around it.
 */
export async function isCutOut(image: Buffer): Promise<boolean> {
  const source = sharp(image, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });
  if (!(await source.metadata()).hasAlpha) return false;
  const { data, info } = await source
    .clone()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const side = Math.min(Math.max(8, Math.round(shortSideOf(width, height) * 0.04)), width, height);
  const cornerMean = (left: number, top: number) => {
    let sum = 0;
    for (let y = top; y < top + side; y++) {
      for (let x = left; x < left + side; x++) {
        sum += data[(y * width + x) * channels + channels - 1] ?? 255;
      }
    }
    return sum / (side * side);
  };
  return [
    [0, 0],
    [width - side, 0],
    [0, height - side],
    [width - side, height - side],
  ].every(([left = 0, top = 0]) => cornerMean(left, top) < CORNER_ALPHA_MAX);
}

/**
 * "Crop to a circle" (A130.3): the largest centred square, masked to the largest circle so its
 * corners are transparent, at most `maxDimension` a side, as WebP with alpha and no metadata.
 */
export async function cropToCircle(
  image: Buffer,
  maxDimension: number,
): Promise<{ data: Buffer; width: number; height: number }> {
  const upright = await sharp(image, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
    .rotate()
    .png()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = upright.info;
  const side = shortSideOf(width, height);
  const size = Math.min(side, maxDimension);
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
      `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`,
  );
  const { data, info } = await sharp(upright.data)
    .extract({
      left: Math.floor((width - side) / 2),
      top: Math.floor((height - side) / 2),
      width: side,
      height: side,
    })
    .resize(size, size)
    .ensureAlpha()
    .composite([{ input: mask, blend: 'dest-in' }])
    .webp({ quality: 82, alphaQuality: 100 })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
