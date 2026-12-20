import sharp, { type Sharp } from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  cutOutPng,
  largeJpeg,
  phonePhotoWithGps,
  photoWithBackgroundJpeg,
  smallPhotoJpeg,
  svgWithScript,
} from '@/tests/fixtures/menu/make';
import {
  checkAndReencode,
  cropToCircle,
  isCutOut,
  MENU_PHOTO_SHORT_SIDE_MIN,
  MENU_PHOTO_SHORT_SIDE_SOFT,
  shortSideOf,
} from './image';

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 4, g: 185, b: 11 } } });

/** A phone-style photo: landscape pixels, a "rotate 90°" orientation tag and GPS coordinates. */
function phonePhoto() {
  return solid(400, 200)
    .withExif({
      IFD0: { Make: 'PhoneCo', Model: 'Phone 15' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '42/1 20/1 4/1',
        GPSLongitudeRef: 'W',
        GPSLongitude: '71/1 5/1 26/1',
      },
    })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
}

describe('checkAndReencode', () => {
  it('re-encodes a photo to WebP with no metadata left, upright', async () => {
    const input = await phonePhoto();
    expect((await sharp(input).metadata()).exif).toBeDefined();

    const result = await checkAndReencode(input, 2000);
    if (!result.ok) throw new Error(result.reason);

    const output = await sharp(result.data).metadata();
    expect(output.format).toBe('webp');
    expect(output.exif).toBeUndefined();
    expect(output.icc).toBeUndefined();
    expect(output.orientation).toBeUndefined();
    // The orientation tag was applied to the pixels before it was dropped.
    expect([result.width, result.height]).toEqual([200, 400]);
    expect(result.data.includes('PhoneCo')).toBe(false);
  });

  it('shrinks large images to the purpose limit and never enlarges small ones', async () => {
    const large = await checkAndReencode(await solid(4000, 3000).png().toBuffer(), 1600);
    expect(large.ok && [large.width, large.height]).toEqual([1600, 1200]);

    const small = await checkAndReencode(await solid(120, 80).webp().toBuffer(), 1600);
    expect(small.ok && [small.width, small.height]).toEqual([120, 80]);
  });

  it('accepts JPEG, PNG, WebP and AVIF', async () => {
    for (const encode of [
      (i: Sharp) => i.jpeg(),
      (i: Sharp) => i.png(),
      (i: Sharp) => i.webp(),
      (i: Sharp) => i.avif(),
    ]) {
      expect((await checkAndReencode(await encode(solid(64, 64)).toBuffer(), 512)).ok).toBe(true);
    }
  });

  it.each([
    [
      'an SVG with a script',
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>',
      ),
    ],
    ['an HTML page', Buffer.from('<!doctype html><script>alert(1)</script>')],
    ['plain text', Buffer.from('just some text')],
    ['an empty file', Buffer.alloc(0)],
  ])('rejects %s', async (_label, input) => {
    expect(await checkAndReencode(input, 512)).toEqual({
      ok: false,
      code: 'BAD_TYPE',
      reason: 'Only JPEG, PNG, WebP and AVIF images are accepted.',
    });
  });

  it('rejects GIFs', async () => {
    const gif = await solid(32, 32).gif().toBuffer();
    expect((await checkAndReencode(gif, 512)).ok).toBe(false);
  });

  it('rejects a damaged image', async () => {
    const jpeg = await solid(256, 256).jpeg().toBuffer();
    const result = await checkAndReencode(jpeg.subarray(0, 200), 512);
    expect(result).toEqual({
      ok: false,
      code: 'UNREADABLE',
      reason: 'The image could not be read. Try a different file.',
    });
  });

  it('drops anything hidden after the image data', async () => {
    const jpeg = await solid(64, 64).jpeg().toBuffer();
    const polyglot = Buffer.concat([jpeg, Buffer.from('<script>alert(1)</script>')]);

    const result = await checkAndReencode(polyglot, 512);
    if (!result.ok) throw new Error(result.reason);
    expect(result.data.includes('<script>')).toBe(false);
  });

  it('refuses images that would decode to too many pixels', async () => {
    // Tiny on disk, 42 megapixels once decoded.
    const bomb = await solid(7000, 6000).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    expect((await checkAndReencode(bomb, 2000)).ok).toBe(false);
  }, 30_000);
});

const MB = 1024 * 1024;

async function alphaAt(image: Buffer, x: number, y: number) {
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data[(y * info.width + x) * info.channels + 3];
}

describe('menu photos: the short side', () => {
  it('measures the shorter edge', () => {
    expect(shortSideOf(1400, 1050)).toBe(1050);
    expect(shortSideOf(480, 360)).toBe(360);
  });

  it.each([
    [599, false, true],
    [600, true, true],
    [831, true, true],
    [832, true, false],
  ])('%i px is kept: %s, soft: %s', (side, kept, soft) => {
    expect(shortSideOf(side, 2000) >= MENU_PHOTO_SHORT_SIDE_MIN).toBe(kept);
    expect(shortSideOf(2000, side) < MENU_PHOTO_SHORT_SIDE_SOFT).toBe(soft);
  });
});

describe('menu photos: isCutOut', () => {
  it('is true for a dish on a transparent background', async () => {
    expect(await isCutOut(await cutOutPng())).toBe(true);
    expect(
      await isCutOut(
        await sharp(await cutOutPng(900))
          .webp()
          .toBuffer(),
      ),
    ).toBe(true);
  });

  it('is false for an opaque photo, with or without an alpha channel', async () => {
    expect(await isCutOut(await photoWithBackgroundJpeg())).toBe(false);
    const opaqueWithAlpha = await sharp(await photoWithBackgroundJpeg(800, 600))
      .ensureAlpha()
      .png()
      .toBuffer();
    expect((await sharp(opaqueWithAlpha).metadata()).hasAlpha).toBe(true);
    expect(await isCutOut(opaqueWithAlpha)).toBe(false);
  });

  it('is false when one corner is opaque', async () => {
    const corner = await sharp({
      create: { width: 80, height: 80, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const marked = await sharp(await cutOutPng())
      .composite([{ input: corner, left: 1600 - 80, top: 1600 - 80 }])
      .png()
      .toBuffer();
    expect(await isCutOut(marked)).toBe(false);
  });
});

describe('menu photos: cropToCircle', () => {
  it('takes the centred square and makes its corners transparent', async () => {
    const crop = await cropToCircle(await photoWithBackgroundJpeg(), 2000);
    expect([crop.width, crop.height]).toEqual([1050, 1050]);
    const meta = await sharp(crop.data).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.hasAlpha).toBe(true);
    expect(meta.exif).toBeUndefined();
    expect(await alphaAt(crop.data, 0, 0)).toBe(0);
    expect(await alphaAt(crop.data, 1049, 1049)).toBe(0);
    expect(await alphaAt(crop.data, 525, 525)).toBe(255);
    expect(await isCutOut(crop.data)).toBe(true);
  });

  it('keeps within the size limit', async () => {
    const crop = await cropToCircle(await photoWithBackgroundJpeg(), 800);
    expect([crop.width, crop.height]).toEqual([800, 800]);
  });
});

describe('the menu photo fixtures', () => {
  it('has GPS in the phone photo until it is re-encoded', async () => {
    const phone = await phonePhotoWithGps();
    const exif = (await sharp(phone).metadata()).exif;
    expect(exif).toBeDefined();
    // The GPSInfo pointer (tag 0x8825, type LONG) in the TIFF header's byte order.
    const littleEndian = exif?.subarray(6, 8).toString('latin1') === 'II';
    const gpsPointer = littleEndian ? [0x25, 0x88, 0x04, 0x00] : [0x88, 0x25, 0x00, 0x04];
    expect(exif?.includes(Buffer.from(gpsPointer))).toBe(true);

    const result = await checkAndReencode(phone, 2000);
    if (!result.ok) throw new Error(result.reason);
    expect((await sharp(result.data).metadata()).exif).toBeUndefined();
    expect(result.data.includes('PhoneCo')).toBe(false);
  });

  it('makes a JPEG over the 8 MB limit, a small photo and a scripted SVG', async () => {
    expect((await largeJpeg()).byteLength).toBeGreaterThan(8 * MB);
    const small = await sharp(await smallPhotoJpeg()).metadata();
    expect([small.width, small.height]).toEqual([480, 360]);
    expect((await checkAndReencode(await svgWithScript(), 2000)).ok).toBe(false);
  }, 30_000);
});
