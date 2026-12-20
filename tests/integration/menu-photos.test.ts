import { PrismaPg } from '@prisma/adapter-pg';
import sharp from 'sharp';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { UserActor } from '@/server/auth/session';
import { PrismaClient } from '@/server/db/generated/client';
import { isCutOut } from '@/server/modules/uploads/image';
import { MENU_PHOTO_WORDS } from '@/server/modules/uploads/menu-photo';
import { objectSize, presignDownload, readObject, writeObject } from '@/server/storage/s3';
import {
  cutOutPng,
  phonePhotoWithGps,
  photoWithBackgroundJpeg,
  smallPhotoJpeg,
  svgWithScript,
} from '../fixtures/menu/make';
import { nextHeaders, switchBrowser } from './support/browser';
import { type StaffMember, staffMember } from './support/staff';

/*
 * F12.5 §6: menu photos through the upload pipeline (the short side, the cut-out check, the
 * private source of a photo with a background), "Crop to a circle" and its job, the daily
 * cleanup (with the blog covers and site pictures nothing uses, F15 I3), and who may crop.
 */

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: [] })),
}));
vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/realtime/pusher', () => ({
  publish: vi.fn<() => Promise<void>>(async () => undefined),
  signSubscription: vi.fn<() => void>(),
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const actions = await import('@/server/modules/uploads/actions');
const service = await import('@/server/modules/uploads/service');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const IMMUTABLE = 'public, max-age=31536000, immutable';

let migrator: PrismaClient;
let taylor: StaffMember;
let robin: StaffMember;
let daniel: StaffMember;
let alex: StaffMember;
let morgan: StaffMember;
let casey: StaffMember;
let demoAdmin: StaffMember;

const put = (url: string, body: Buffer, contentType: string) =>
  fetch(url, {
    method: 'PUT',
    headers: { 'content-type': contentType },
    body: new Uint8Array(body),
  });

/** Requests, uploads and confirms like the dish form does, then runs the check. */
async function uploaded(
  actor: UserActor,
  body: Buffer,
  contentType = 'image/jpeg',
  purpose: 'MENU_IMAGE' | 'REFUND_PHOTO' = 'MENU_IMAGE',
) {
  const request = await service.requestUpload(actor, {
    purpose,
    contentType,
    sizeBytes: body.byteLength,
  });
  expect((await put(request.url, body, contentType)).status).toBe(200);
  await service.confirmUpload(actor, { uploadId: request.uploadId });
  const outcome = await service.processUpload(request.uploadId);
  return { uploadId: request.uploadId, outcome };
}

const row = (id: string) => migrator.upload.findUniqueOrThrow({ where: { id } });

const backdate = (ids: string[], ms: number) =>
  migrator.upload.updateMany({
    where: { id: { in: ids } },
    data: { createdAt: new Date(Date.now() - ms) },
  });

/**
 * The public file as stored, headers included. The test storage serves no anonymous reads, so
 * this asks through a signed link.
 */
const stored = async (uploadId: string) =>
  fetch(await presignDownload('PUBLIC', `menu-image/${uploadId}.webp`, 60));

const sentCrops = () =>
  mocks.send.mock.calls
    .map(([event]) => event as { name: string; data: { uploadId: string }; id?: string })
    .filter((event) => event.name === 'upload.crop-requested');

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  taylor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  robin = await staffMember(migrator, 'content_editor', { name: 'Robin Ellis' });
  daniel = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  alex = await staffMember(migrator, 'kitchen', { name: 'Alex Kim' });
  morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
  casey = await staffMember(migrator, 'customer', { name: 'Casey Park' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
});

beforeEach(() => {
  mocks.send.mockClear();
});

afterAll(async () => {
  await migrator.$disconnect();
});

// ------------------------------------------------------------------ the pipeline (§6.1)

describe('a menu photo upload (§6.1)', () => {
  it('stores a cut-out as it is: public, immutable, READY with its shape and size', async () => {
    const { uploadId, outcome } = await uploaded(taylor.actor, await cutOutPng(), 'image/png');
    expect(outcome).toBe('ready');
    expect(await row(uploadId)).toMatchObject({
      status: 'READY',
      bucket: 'PUBLIC',
      key: `menu-image/${uploadId}.webp`,
      shape: 'cutout',
      width: 1600,
      height: 1600,
      contentType: 'image/webp',
    });
    expect(await objectSize('PRIVATE', `quarantine/${uploadId}`)).toBeNull();

    const view = await service.getMenuPhotoStatus(taylor.actor, { uploadId });
    expect(view).toEqual({
      uploadId,
      status: 'READY',
      url: `${process.env.S3_PUBLIC_URL}/menu-image/${uploadId}.webp`,
      expiresAt: null,
      width: 1600,
      height: 1600,
      soft: false,
      shape: 'cutout',
    });
    // The upload status answers the same for a READY photo.
    expect(await service.getUpload(taylor.actor, { uploadId })).toEqual(view);
    const served = await stored(uploadId);
    expect(served.status).toBe(200);
    expect(served.headers.get('cache-control')).toBe(IMMUTABLE);
  });

  it('marks a photo between 600 and 832 px on its short side as soft', async () => {
    const { uploadId, outcome } = await uploaded(taylor.actor, await cutOutPng(700), 'image/png');
    expect(outcome).toBe('ready');
    expect(await service.getMenuPhotoStatus(taylor.actor, { uploadId })).toMatchObject({
      status: 'READY',
      width: 700,
      height: 700,
      soft: true,
    });
  });

  it('keeps a photo with a background private, without its metadata, as NOT_CUT_OUT', async () => {
    const { uploadId, outcome } = await uploaded(taylor.actor, await phonePhotoWithGps());
    expect(outcome).toBe('not-cut-out');
    expect(await row(uploadId)).toMatchObject({
      status: 'NOT_CUT_OUT',
      bucket: 'PRIVATE',
      key: `menu-image-source/${uploadId}.webp`,
      shape: null,
      width: 1600,
      height: 1200,
    });
    expect(await objectSize('PUBLIC', `menu-image/${uploadId}.webp`)).toBeNull();
    expect(await objectSize('PRIVATE', `quarantine/${uploadId}`)).toBeNull();
    const source = await readObject('PRIVATE', `menu-image-source/${uploadId}.webp`, 8 << 20);
    const metadata = await sharp(source).metadata();
    expect(metadata.format).toBe('webp');
    expect(metadata.exif).toBeUndefined();

    const view = await service.getMenuPhotoStatus(taylor.actor, { uploadId });
    if (view.status !== 'NOT_CUT_OUT') throw new Error(`photo is ${view.status}`);
    expect(view).toMatchObject({
      uploadId,
      width: 1600,
      height: 1200,
      soft: false,
      words: 'This photo has a background. Dish photos are cut-outs that sit on our round plate.',
    });
    expect(view.previewUrl).toContain('X-Amz-Signature');
    expect(Date.parse(view.expiresAt) - Date.now()).toBeLessThanOrEqual(300_000);
    expect((await fetch(view.previewUrl)).status).toBe(200);
    // Never usable as is: the generic status doesn't hand it out.
    await expect(service.getUpload(taylor.actor, { uploadId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('refuses a photo under 600 px on its short side and keeps its size', async () => {
    const { uploadId, outcome } = await uploaded(taylor.actor, await smallPhotoJpeg());
    expect(outcome).toBe('rejected');
    const view = {
      uploadId,
      status: 'REJECTED',
      code: 'TOO_SMALL',
      reason: MENU_PHOTO_WORDS.tooSmall,
      width: 480,
      height: 360,
    };
    expect(await service.getMenuPhotoStatus(taylor.actor, { uploadId })).toEqual(view);
    expect(await service.getUpload(taylor.actor, { uploadId })).toEqual(view);
    expect(await objectSize('PRIVATE', `quarantine/${uploadId}`)).toBeNull();
    expect(await objectSize('PRIVATE', `menu-image-source/${uploadId}.webp`)).toBeNull();
  });

  it('refuses an SVG with a script as BAD_TYPE, with no size', async () => {
    const { uploadId, outcome } = await uploaded(taylor.actor, await svgWithScript(), 'image/png');
    expect(outcome).toBe('rejected');
    expect(await service.getMenuPhotoStatus(taylor.actor, { uploadId })).toEqual({
      uploadId,
      status: 'REJECTED',
      code: 'BAD_TYPE',
      reason: 'Only JPEG, PNG, WebP and AVIF images are accepted.',
    });
  });

  it('answers only the owner, and only for menu photos', async () => {
    const { uploadId } = await uploaded(taylor.actor, await photoWithBackgroundJpeg());
    for (const actor of [robin.actor, daniel.actor, demoAdmin.actor]) {
      await expect(service.getMenuPhotoStatus(actor, { uploadId })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    }
    const refund = await uploaded(
      casey.actor,
      await phonePhotoWithGps(),
      'image/jpeg',
      'REFUND_PHOTO',
    );
    expect(refund.outcome).toBe('ready');
    expect((await row(refund.uploadId)).shape).toBeNull();
    await expect(
      service.getMenuPhotoStatus(casey.actor, { uploadId: refund.uploadId }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('answers the menu photo status through its action for menu staff only', async () => {
    const { uploadId } = await uploaded(taylor.actor, await cutOutPng(), 'image/png');
    switchBrowser(taylor.browser);
    expect((await actions.menuPhotoStatusAction({ uploadId }))?.data).toMatchObject({
      uploadId,
      status: 'READY',
      shape: 'cutout',
    });
    for (const staff of [alex, morgan, casey]) {
      switchBrowser(staff.browser);
      expect((await actions.menuPhotoStatusAction({ uploadId }))?.serverError?.code).toBe(
        'FORBIDDEN',
      );
    }
  });
});

// ------------------------------------------------------------------ "Crop to a circle" (§6.2)

describe('cropping a photo with a background to a circle (§6.2)', () => {
  it('makes a new public upload with transparent corners from the private source', async () => {
    const source = await uploaded(taylor.actor, await photoWithBackgroundJpeg());
    expect(source.outcome).toBe('not-cut-out');

    switchBrowser(taylor.browser);
    const answer = await actions.cropMenuPhotoAction({ uploadId: source.uploadId });
    expect(answer?.serverError).toBeUndefined();
    const crop = answer.data!;
    expect(crop).toEqual({ uploadId: expect.any(String), status: 'CHECKING' });
    expect(crop.uploadId).not.toBe(source.uploadId);
    expect(sentCrops()).toEqual([
      expect.objectContaining({
        name: 'upload.crop-requested',
        data: { uploadId: crop.uploadId },
        id: `upload-crop-${crop.uploadId}`,
      }),
    ]);
    expect(await row(crop.uploadId)).toMatchObject({
      status: 'PENDING',
      bucket: 'PUBLIC',
      purpose: 'MENU_IMAGE',
      ownerId: taylor.userId,
      derivedFromId: source.uploadId,
      key: `menu-image/${crop.uploadId}.webp`,
    });
    expect(await service.getMenuPhotoStatus(taylor.actor, { uploadId: crop.uploadId })).toEqual({
      uploadId: crop.uploadId,
      status: 'CHECKING',
    });
    // The upload check leaves the crop to its own job.
    expect(await service.processUpload(crop.uploadId)).toBe('skipped');

    expect(await service.makeCircleCrop(crop.uploadId)).toBe('ready');
    expect(await service.makeCircleCrop(crop.uploadId)).toBe('skipped');
    expect(await service.getMenuPhotoStatus(taylor.actor, { uploadId: crop.uploadId })).toEqual({
      uploadId: crop.uploadId,
      status: 'READY',
      url: `${process.env.S3_PUBLIC_URL}/menu-image/${crop.uploadId}.webp`,
      expiresAt: null,
      width: 1050,
      height: 1050,
      soft: false,
      shape: 'circle',
    });
    const served = await stored(crop.uploadId);
    expect(served.headers.get('cache-control')).toBe(IMMUTABLE);
    const circle = Buffer.from(await served.arrayBuffer());
    expect((await sharp(circle).metadata()).hasAlpha).toBe(true);
    expect(await isCutOut(circle)).toBe(true);
    // The source stays private and as it was.
    expect(await row(source.uploadId)).toMatchObject({ status: 'NOT_CUT_OUT', bucket: 'PRIVATE' });

    // A source is cropped once: asking again answers the same new upload, with nothing queued.
    mocks.send.mockClear();
    const again = await actions.cropMenuPhotoAction({ uploadId: source.uploadId });
    expect(again?.data).toEqual(crop);
    expect(sentCrops()).toEqual([]);
  });

  it('answers the same crop to two presses at once, and queues it again while it is pending', async () => {
    const source = await uploaded(taylor.actor, await photoWithBackgroundJpeg());
    const [first, second] = await Promise.all([
      service.cropMenuPhoto(taylor.actor, { uploadId: source.uploadId }),
      service.cropMenuPhoto(taylor.actor, { uploadId: source.uploadId }),
    ]);
    expect(second).toEqual(first);
    expect(await migrator.upload.count({ where: { derivedFromId: source.uploadId } })).toBe(1);
    expect(new Set(sentCrops().map((event) => event.id))).toEqual(
      new Set([`upload-crop-${first.uploadId}`]),
    );
  });

  it('refuses the crop when its source is gone before the job runs', async () => {
    const source = await uploaded(taylor.actor, await photoWithBackgroundJpeg());
    const crop = await service.cropMenuPhoto(taylor.actor, { uploadId: source.uploadId });
    await migrator.upload.update({ where: { id: source.uploadId }, data: { status: 'DELETED' } });

    expect(await service.makeCircleCrop(crop.uploadId)).toBe('rejected');
    expect(await service.getMenuPhotoStatus(taylor.actor, { uploadId: crop.uploadId })).toEqual({
      uploadId: crop.uploadId,
      status: 'REJECTED',
      code: 'UNREADABLE',
      reason: MENU_PHOTO_WORDS.cropFailed,
    });
    expect(await objectSize('PUBLIC', `menu-image/${crop.uploadId}.webp`)).toBeNull();
  });

  it('words a crop whose retries ran out, and leaves a finished one alone', async () => {
    const source = await uploaded(taylor.actor, await photoWithBackgroundJpeg());
    const crop = await service.cropMenuPhoto(taylor.actor, { uploadId: source.uploadId });
    expect(await service.failCircleCrop(crop.uploadId)).toBe('rejected');
    expect(await service.failCircleCrop(crop.uploadId)).toBe('skipped');
    expect(await service.makeCircleCrop(crop.uploadId)).toBe('skipped');
    expect(await service.failCircleCrop(source.uploadId)).toBe('skipped');
  });

  it('refuses anything but the actor’s own photo with a background from the last day', async () => {
    const withBackground = await uploaded(taylor.actor, await photoWithBackgroundJpeg());
    const cutOut = await uploaded(taylor.actor, await cutOutPng(), 'image/png');
    const old = await uploaded(taylor.actor, await photoWithBackgroundJpeg());
    await migrator.upload.update({
      where: { id: old.uploadId },
      data: { createdAt: new Date(Date.now() - DAY - HOUR) },
    });
    const small = await uploaded(taylor.actor, await smallPhotoJpeg());
    const refund = await uploaded(
      taylor.actor,
      await phonePhotoWithGps(),
      'image/jpeg',
      'REFUND_PHOTO',
    );
    const done = await service.cropMenuPhoto(taylor.actor, { uploadId: withBackground.uploadId });
    expect(await service.makeCircleCrop(done.uploadId)).toBe('ready');
    mocks.send.mockClear();

    switchBrowser(taylor.browser);
    for (const uploadId of [
      cutOut.uploadId,
      old.uploadId,
      small.uploadId,
      refund.uploadId,
      done.uploadId,
      uuid(),
    ]) {
      expect((await actions.cropMenuPhotoAction({ uploadId }))?.serverError?.code).toBe(
        'NOT_FOUND',
      );
    }
    // Someone else's photo, the admin's included: NOT_FOUND, as if it weren't there.
    const robins = await uploaded(robin.actor, await photoWithBackgroundJpeg());
    for (const staff of [taylor, daniel]) {
      switchBrowser(staff.browser);
      expect(
        (await actions.cropMenuPhotoAction({ uploadId: robins.uploadId }))?.serverError?.code,
      ).toBe('NOT_FOUND');
    }
    expect(sentCrops()).toEqual([]);
    expect(await migrator.upload.count({ where: { derivedFromId: robins.uploadId } })).toBe(0);
  });

  it('refuses the demo admin, the kitchen, support and customers, and odd input', async () => {
    const source = await uploaded(taylor.actor, await photoWithBackgroundJpeg());
    switchBrowser(demoAdmin.browser);
    const demo = await actions.cropMenuPhotoAction({ uploadId: source.uploadId });
    expect(demo?.serverError).toMatchObject({
      code: 'DEMO_READ_ONLY',
      message: 'Read-only in the demo',
    });
    await expect(
      service.cropMenuPhoto(demoAdmin.actor, { uploadId: source.uploadId }),
    ).rejects.toMatchObject({ code: 'DEMO_READ_ONLY' });
    for (const staff of [alex, morgan, casey]) {
      switchBrowser(staff.browser);
      expect(
        (await actions.cropMenuPhotoAction({ uploadId: source.uploadId }))?.serverError?.code,
      ).toBe('FORBIDDEN');
      await expect(
        service.cropMenuPhoto(staff.actor, { uploadId: source.uploadId }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }

    switchBrowser(taylor.browser);
    expect(
      (await actions.cropMenuPhotoAction({ uploadId: 'japchae' }))?.validationErrors,
    ).toBeDefined();
    expect(
      (
        await actions.cropMenuPhotoAction({
          uploadId: source.uploadId,
          shape: 'circle',
        } as never)
      )?.validationErrors,
    ).toBeDefined();
    expect(sentCrops()).toEqual([]);
    expect(await migrator.upload.count({ where: { derivedFromId: source.uploadId } })).toBe(0);
  });
});

// ------------------------------------------------------------------ the daily cleanup (§6.5)

describe('the daily menu photo cleanup (§6.5)', () => {
  let dishId: string;

  beforeAll(async () => {
    ({ id: dishId } = await migrator.menuItem.create({
      data: {
        slug: `cleanup-${uuid().slice(-8)}`,
        title: `Cleanup ${uuid().slice(-6)}`,
        description: 'A dish for the photo cleanup suite.',
        cuisine: 'KOREAN',
        priceCents: 1299,
      },
      select: { id: true },
    }));
  });

  // Other suites count every dish in the shared database; its photo rows go with it.
  afterAll(async () => {
    await migrator.menuItem.delete({ where: { id: dishId } });
  });

  const photo = (uploadId: string, place: { position: number } | { removedAt: Date }) =>
    migrator.menuItemPhoto.create({
      data: {
        menuItemId: dishId,
        url: `https://cdn.foodz.test/menu-image/${uploadId}.webp`,
        uploadId,
        madeAs: 'CUTOUT',
        decorative: true,
        addedAt: new Date(Date.now() - 40 * DAY),
        ...('position' in place
          ? { position: place.position }
          : { position: null, removedAt: place.removedAt }),
      },
    });

  it('deletes the files nothing uses any more, and keeps every row', async () => {
    const cutOut = async () =>
      (await uploaded(taylor.actor, await cutOutPng(), 'image/png')).uploadId;
    const removedLongAgo = await cutOut();
    const removedRecently = await cutOut();
    const sharedWithLive = await cutOut();
    const live = await cutOut();
    const unattached = await cutOut();
    const unattachedFresh = await cutOut();
    const source = (await uploaded(taylor.actor, await photoWithBackgroundJpeg())).uploadId;
    await backdate(
      [removedLongAgo, removedRecently, sharedWithLive, live, unattached, source],
      DAY + HOUR,
    );
    await photo(removedLongAgo, { removedAt: new Date(Date.now() - 31 * DAY) });
    await photo(removedRecently, { removedAt: new Date(Date.now() - 10 * DAY) });
    await photo(sharedWithLive, { removedAt: new Date(Date.now() - 31 * DAY) });
    await photo(sharedWithLive, { position: 1 });
    await photo(live, { position: 2 });

    const counts = await service.cleanUpMenuPhotos();
    expect(counts.removedFiles).toBeGreaterThanOrEqual(1);
    expect(counts.unattachedFiles).toBeGreaterThanOrEqual(2);
    expect(counts.failed).toBe(0);

    const statuses = Object.fromEntries(
      (
        await migrator.upload.findMany({
          where: {
            id: {
              in: [
                removedLongAgo,
                removedRecently,
                sharedWithLive,
                live,
                unattached,
                unattachedFresh,
                source,
              ],
            },
          },
          select: { id: true, status: true },
        })
      ).map((upload) => [upload.id, upload.status]),
    );
    expect(statuses).toEqual({
      [removedLongAgo]: 'DELETED',
      [removedRecently]: 'READY',
      [sharedWithLive]: 'READY',
      [live]: 'READY',
      [unattached]: 'DELETED',
      [unattachedFresh]: 'READY',
      [source]: 'DELETED',
    });
    expect(await objectSize('PUBLIC', `menu-image/${removedLongAgo}.webp`)).toBeNull();
    expect(await objectSize('PUBLIC', `menu-image/${unattached}.webp`)).toBeNull();
    expect(await objectSize('PRIVATE', `menu-image-source/${source}.webp`)).toBeNull();
    for (const kept of [removedRecently, sharedWithLive, live, unattachedFresh]) {
      expect(await objectSize('PUBLIC', `menu-image/${kept}.webp`)).not.toBeNull();
    }
    // The photo rows stay for History; only the one whose file went stops offering Restore.
    expect(await migrator.menuItemPhoto.count({ where: { menuItemId: dishId } })).toBe(5);
    const gone = await migrator.menuItemPhoto.findMany({
      where: { menuItemId: dishId, fileDeletedAt: { not: null } },
      select: { uploadId: true },
    });
    expect(gone).toEqual([{ uploadId: removedLongAgo }]);
    // A file that is gone answers like an unknown upload.
    await expect(
      service.getMenuPhotoStatus(taylor.actor, { uploadId: unattached }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // The next night has nothing left of these to do.
    const next = await service.cleanUpMenuPhotos();
    expect(next).toEqual({ removedFiles: 0, unattachedFiles: 0, failed: 0 });
  });
});

/** A processed staff image with its file, uploaded `age` ago. */
async function image(purpose: 'BLOG_COVER' | 'SITE_IMAGE', age: number) {
  const id = uuid();
  const key = `${purpose === 'BLOG_COVER' ? 'blog' : 'site'}/${id}.webp`;
  await writeObject('PUBLIC', key, await cutOutPng(), { contentType: 'image/webp' });
  await migrator.upload.create({
    data: {
      id,
      key,
      bucket: 'PUBLIC',
      purpose,
      status: 'READY',
      ownerId: taylor.userId,
      contentType: 'image/webp',
      sizeBytes: 42_000,
      width: 1600,
      height: 800,
      processedAt: new Date(),
      createdAt: new Date(Date.now() - age),
    },
  });
  return { id, key };
}

describe('the daily cleanup of staff images nothing uses (F15 I3)', () => {
  const posts: string[] = [];

  afterAll(async () => {
    await migrator.$transaction([
      migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
      migrator.blogPost.deleteMany({ where: { id: { in: posts } } }),
    ]);
  });

  it('deletes the files of old ones no post or site item names, and keeps every row', async () => {
    const coverUnused = await image('BLOG_COVER', DAY + HOUR);
    const coverUsed = await image('BLOG_COVER', DAY + HOUR);
    const coverFresh = await image('BLOG_COVER', HOUR);
    const pictureUnused = await image('SITE_IMAGE', DAY + HOUR);
    const pictureInWork = await image('SITE_IMAGE', DAY + HOUR);
    const post = await migrator.blogPost.create({
      data: {
        authorId: taylor.userId,
        title: `Cleanup ${uuid().slice(-6)}`,
        coverUploadId: coverUsed.id,
      },
      select: { id: true },
    });
    posts.push(post.id);
    // A picture an editor has put in a working copy but not published yet.
    const item = await migrator.contentPage.findUniqueOrThrow({
      where: { slug: 'search-and-sharing' },
      select: { workingCopy: true },
    });
    await migrator.$executeRaw`UPDATE content_pages
      SET working_copy = working_copy || jsonb_build_object('cleanupProbe', ${pictureInWork.id}::text)
      WHERE slug = 'search-and-sharing'`;
    try {
      const counts = await service.cleanUpStaffImages();
      expect(counts.unattachedFiles).toBeGreaterThanOrEqual(2);
      expect(counts.failed).toBe(0);
    } finally {
      await migrator.contentPage.update({
        where: { slug: 'search-and-sharing' },
        data: { workingCopy: item.workingCopy ?? {} },
      });
    }

    const all = [coverUnused, coverUsed, coverFresh, pictureUnused, pictureInWork];
    const statuses = Object.fromEntries(
      (
        await migrator.upload.findMany({
          where: { id: { in: all.map((one) => one.id) } },
          select: { id: true, status: true },
        })
      ).map((upload) => [upload.id, upload.status]),
    );
    expect(statuses).toEqual({
      [coverUnused.id]: 'DELETED',
      [coverUsed.id]: 'READY',
      [coverFresh.id]: 'READY',
      [pictureUnused.id]: 'DELETED',
      [pictureInWork.id]: 'READY',
    });
    for (const gone of [coverUnused, pictureUnused]) {
      expect(await objectSize('PUBLIC', gone.key)).toBeNull();
    }
    for (const kept of [coverUsed, coverFresh, pictureInWork]) {
      expect(await objectSize('PUBLIC', kept.key)).not.toBeNull();
    }
  });
});
