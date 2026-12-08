// The menu admin's photo fixtures (F12.5 §19): the story's six files, drawn in memory so no
// binary of unknown origin is committed. `npx tsx tests/fixtures/menu/make.ts <dir>` writes them
// to a folder for trying the upload by hand.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const PLATE = { r: 196, g: 120, b: 52 };
const TABLE = { r: 233, g: 226, b: 210 };

/** A round dish on a fully transparent square: what a cut-out looks like. */
export function cutOutPng(size = 1600): Promise<Buffer> {
  const radius = Math.round(size * 0.44);
  const dish = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
      `<circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="rgb(${PLATE.r},${PLATE.g},${PLATE.b})"/></svg>`,
  );
  return sharp({
    create: { width: size, height: size, channels: 4, background: { ...PLATE, alpha: 0 } },
  })
    .composite([{ input: dish }])
    .png()
    .toBuffer();
}

/** A dish photographed on a table: opaque everywhere, so it isn't a cut-out. */
export function photoWithBackgroundJpeg(width = 1400, height = 1050): Promise<Buffer> {
  const radius = Math.round(Math.min(width, height) * 0.4);
  const dish = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<circle cx="${width / 2}" cy="${height / 2}" r="${radius}" fill="rgb(${PLATE.r},${PLATE.g},${PLATE.b})"/></svg>`,
  );
  return sharp({ create: { width, height, channels: 3, background: TABLE } })
    .composite([{ input: dish }])
    .jpeg({ quality: 85 })
    .toBuffer();
}

/** 480 × 360: under the 600 px short side. */
export const smallPhotoJpeg = () => photoWithBackgroundJpeg(480, 360);

/** An SVG that would run a script if it were ever served as an image. */
export const svgWithScript = () =>
  Promise.resolve(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">' +
        '<script>alert(document.cookie)</script><circle cx="400" cy="400" r="300"/></svg>',
    ),
  );

/** About 12 MB: noise at full quality barely compresses. */
export function largeJpeg(): Promise<Buffer> {
  return sharp({
    create: {
      width: 2600,
      height: 2000,
      channels: 3,
      // The types require a background; sharp ignores it when noise is given.
      background: TABLE,
      noise: { type: 'gaussian', mean: 128, sigma: 110 },
    },
  })
    .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
    .toBuffer();
}

/** A phone photo with the camera's make and the GPS position it was taken at. */
export function phonePhotoWithGps(): Promise<Buffer> {
  return sharp({
    create: { width: 1600, height: 1200, channels: 3, background: TABLE },
  })
    .withExif({
      IFD0: { Make: 'PhoneCo', Model: 'Phone 15' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '42/1 20/1 4/1',
        GPSLongitudeRef: 'W',
        GPSLongitude: '71/1 5/1 26/1',
      },
    })
    .jpeg({ quality: 85 })
    .toBuffer();
}

/** The six fixtures by the file names the story uses. */
export const MENU_PHOTO_FIXTURES: Record<string, () => Promise<Buffer>> = {
  'japchae-cutout.png': () => cutOutPng(),
  'japchae-background.jpg': () => photoWithBackgroundJpeg(),
  'japchae-small.jpg': smallPhotoJpeg,
  'japchae.svg': svgWithScript,
  'japchae-12mb.jpg': largeJpeg,
  'japchae-phone.jpg': phonePhotoWithGps,
};

async function writeAll(dir: string) {
  await mkdir(dir, { recursive: true });
  for (const [name, make] of Object.entries(MENU_PHOTO_FIXTURES)) {
    const data = await make();
    await writeFile(path.join(dir, name), data);
    process.stdout.write(`${name} ${data.byteLength} bytes
`);
  }
}

const invoked = process.argv[1]?.replaceAll('\\', '/') ?? '';
if (invoked.endsWith('tests/fixtures/menu/make.ts')) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: npx tsx tests/fixtures/menu/make.ts <dir>');
    process.exitCode = 1;
  } else {
    writeAll(path.resolve(dir)).catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
  }
}
