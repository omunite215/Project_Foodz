import 'server-only';
import { v7 as uuidv7 } from 'uuid';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { runAs, runAsSystem } from '@/server/db/context';
import { conflict, demoReadOnly, forbidden, invalidInput, notFound } from '@/server/errors';
import { inngest, uploadReceived } from '@/server/jobs/client';
import { cropEvent } from '@/server/jobs/menu-events';
import { logger } from '@/server/logger';
import { cropMenuPhotoInput, type CropMenuPhotoResult } from '@/server/modules/dishes/schema';
import { REFUSALS } from '@/server/modules/dishes/text';
import {
  deleteObject,
  objectSize,
  presignDownload,
  presignUpload,
  publicUrl,
  readObject,
  writeObject,
} from '@/server/storage/s3';
import { checkAndReencode, cropToCircle, isCutOut } from './image';
import {
  cleanupCutoffs,
  croppable,
  isSoft,
  MENU_CLEANUP_BATCH,
  MENU_PHOTO_WORDS,
  menuPhotoSize,
  menuSourceKey,
} from './menu-photo';
import { finalKey, quarantineKey, UPLOAD_POLICIES } from './policy';
import {
  createCropUpload,
  createPendingUpload,
  findCropOf,
  findRemovedMenuFiles,
  findUnattachedMenuUploads,
  findUnattachedStaffImages,
  findUpload,
  markNotCutOut,
  markReady,
  markRejected,
  markUploadsDeleted,
  type UploadRow,
} from './repo';
import {
  type MenuPhotoStatusView,
  requestUploadInput,
  UPLOAD_REJECT_CODES,
  type UploadRejectCode,
  type UploadStatusView,
  uploadIdInput,
} from './schema';

/*
 * Uploads in three steps:
 *   1. requestUpload: the browser gets a short-lived URL to put one file into quarantine.
 *   2. confirmUpload: once the file is there, a background job is queued.
 *   3. processUpload (the job): checks what the file really is, re-encodes it (dropping all
 *      metadata) and stores the result in the public or private bucket. Nothing in quarantine
 *      is ever served to anyone.
 * Who may upload for which purpose is checked by the server action before step 1.
 */

const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));

export async function requestUpload(actor: UserActor, input: unknown) {
  const { purpose, contentType, sizeBytes } = requestUploadInput.parse(input);
  const policy = UPLOAD_POLICIES[purpose];
  if (sizeBytes > policy.maxBytes) {
    throw invalidInput('That file is too large.', {
      sizeBytes: [`Files for this can be at most ${mb(policy.maxBytes)} MB.`],
    });
  }

  const uploadId = uuidv7();
  const key = quarantineKey(uploadId);
  await runAs(actor, (ctx) =>
    createPendingUpload(ctx, {
      id: uploadId,
      key,
      bucket: policy.bucket,
      purpose,
      ownerId: actor.userId,
      contentType,
      sizeBytes,
    }),
  );
  const url = await presignUpload('PRIVATE', key, { contentType, sizeBytes });
  return { uploadId, url, method: 'PUT' as const, headers: { 'content-type': contentType } };
}

export async function confirmUpload(actor: UserActor, input: unknown) {
  const { uploadId } = uploadIdInput.parse(input);
  const upload = await runAs(actor, (ctx) => findUpload(ctx, uploadId));
  if (!upload || upload.ownerId !== actor.userId || upload.status !== 'PENDING') {
    throw notFound('That upload');
  }

  const size = await objectSize('PRIVATE', upload.key);
  if (size === null) throw conflict('The file has not finished uploading yet.');

  // One job per upload, however many times the browser confirms.
  await inngest.send(uploadReceived.create({ uploadId }, { id: `upload-${uploadId}` }));
  return { uploadId, status: 'PROCESSING' as const };
}

const IMMUTABLE = 'public, max-age=31536000, immutable';

export type ProcessOutcome = 'ready' | 'not-cut-out' | 'rejected' | 'skipped';

/** The background job. Returns what happened, for the job log. */
export async function processUpload(uploadId: string): Promise<ProcessOutcome> {
  const upload = await runAsSystem('upload check', (ctx) => findUpload(ctx, uploadId));
  // A circle crop has no file in quarantine: its own job makes it (F12.5 §6.2).
  if (!upload || upload.status !== 'PENDING' || upload.derivedFromId) return 'skipped';
  const policy = UPLOAD_POLICIES[upload.purpose];

  const reject = async (
    code: UploadRejectCode,
    reason: string,
    size?: { width: number; height: number },
  ) => {
    await deleteObject('PRIVATE', upload.key);
    await runAsSystem('upload rejected', (ctx) =>
      markRejected(ctx, uploadId, { code, reason, ...size }),
    );
    return 'rejected' as const;
  };

  const size = await objectSize('PRIVATE', upload.key);
  if (size === null) {
    await runAsSystem('upload missing', (ctx) =>
      markRejected(ctx, uploadId, { code: 'NOT_RECEIVED', reason: 'The file never arrived.' }),
    );
    return 'rejected';
  }
  // The upload URL fixes the size, so this only trips if the storage ignored it.
  if (size !== upload.sizeBytes || size > policy.maxBytes) {
    return reject('TOO_LARGE', `Files for this can be at most ${mb(policy.maxBytes)} MB.`);
  }

  const checked = await checkAndReencode(
    await readObject('PRIVATE', upload.key, policy.maxBytes),
    policy.maxDimension,
  );
  if (!checked.ok) return reject(checked.code, checked.reason);
  const stored = {
    sizeBytes: checked.data.byteLength,
    width: checked.width,
    height: checked.height,
  };

  if (upload.purpose === 'MENU_IMAGE') {
    // F12.5 §6.1: big enough for a phone, then a cut-out on the plate or a source to crop.
    if (menuPhotoSize(checked.width, checked.height) === 'too-small') {
      return reject('TOO_SMALL', MENU_PHOTO_WORDS.tooSmall, stored);
    }
    if (!(await isCutOut(checked.data))) {
      const key = menuSourceKey(uploadId);
      await writeObject('PRIVATE', key, checked.data, {
        contentType: 'image/webp',
        cacheControl: 'private, no-store',
      });
      await runAsSystem('menu photo with a background', (ctx) =>
        markNotCutOut(ctx, uploadId, { key, ...stored }),
      );
      await deleteObject('PRIVATE', upload.key);
      return 'not-cut-out';
    }
  }

  const key = finalKey(upload.purpose, uploadId);
  await writeObject(policy.bucket, key, checked.data, {
    contentType: 'image/webp',
    cacheControl: policy.bucket === 'PUBLIC' ? IMMUTABLE : 'private, no-store',
  });
  await runAsSystem('upload ready', (ctx) =>
    markReady(ctx, uploadId, {
      key,
      ...stored,
      shape: upload.purpose === 'MENU_IMAGE' ? 'cutout' : undefined,
    }),
  );
  await deleteObject('PRIVATE', upload.key);
  return 'ready';
}

const LINK_SECONDS = 300;

const isRejectCode = (value: string | null): value is UploadRejectCode =>
  value !== null && (UPLOAD_REJECT_CODES as readonly string[]).includes(value);

/** The size of a stored menu photo (F12.5 §6.1); nothing for other purposes. */
function menuSize(upload: UploadRow) {
  if (upload.purpose !== 'MENU_IMAGE' || upload.width === null || upload.height === null) {
    return null;
  }
  return { width: upload.width, height: upload.height };
}

const shapeOf = (shape: string | null): { shape?: 'cutout' | 'circle' } =>
  shape === 'cutout' || shape === 'circle' ? { shape } : {};

/**
 * Every answer but a photo with a background, which only `getMenuPhotoStatus` words. A file that
 * is gone (cleaned up) answers NOT_FOUND like an unknown one.
 */
async function statusOf(upload: UploadRow): Promise<UploadStatusView | null> {
  const uploadId = upload.id;
  if (upload.status === 'PENDING') return { uploadId, status: 'CHECKING' };
  if (upload.status === 'REJECTED') {
    const code = isRejectCode(upload.rejectCode) ? upload.rejectCode : 'UNREADABLE';
    return {
      uploadId,
      status: 'REJECTED',
      code,
      reason: upload.rejectedReason ?? 'The image could not be read. Try a different file.',
      ...(code === 'TOO_SMALL' ? menuSize(upload) : null),
    };
  }
  if (upload.status !== 'READY') return null;
  if (upload.bucket === 'PUBLIC') {
    const size = menuSize(upload);
    return {
      uploadId,
      status: 'READY',
      url: publicUrl(upload.key),
      expiresAt: null,
      ...(size ? { ...size, soft: isSoft(size.width, size.height) } : null),
      ...shapeOf(upload.shape),
    };
  }
  return {
    uploadId,
    status: 'READY',
    url: await presignDownload('PRIVATE', upload.key, LINK_SECONDS),
    expiresAt: new Date(Date.now() + LINK_SECONDS * 1000).toISOString(),
  };
}

/**
 * Where an upload stands, for the browser to poll (F6 design 4.4): checking, ready with a fresh
 * 5-minute link for private files, or refused with a code. Only the person who uploaded it may
 * ask (T4): staff reach partner files through the review page. Menu photos are polled through
 * `getMenuPhotoStatus`, which also answers a photo with a background.
 */
export async function getUpload(actor: UserActor, input: unknown): Promise<UploadStatusView> {
  const { uploadId } = uploadIdInput.parse(input);
  const upload = await runAs(actor, (ctx) => findUpload(ctx, uploadId));
  if (!upload || upload.ownerId !== actor.userId) throw notFound('That upload');
  const view = await statusOf(upload);
  if (!view) throw notFound('That upload');
  return view;
}

/**
 * F12.5 §6.1: a menu photo's every state, for the owner only. A photo with a background comes
 * with a 5-minute link to its private source: staff see it, it never goes on the plate.
 */
export async function getMenuPhotoStatus(
  actor: UserActor,
  input: unknown,
): Promise<MenuPhotoStatusView> {
  const { uploadId } = uploadIdInput.parse(input);
  const upload = await runAs(actor, (ctx) => findUpload(ctx, uploadId));
  if (!upload || upload.ownerId !== actor.userId || upload.purpose !== 'MENU_IMAGE') {
    throw notFound('That upload');
  }
  if (upload.status === 'NOT_CUT_OUT' && upload.width !== null && upload.height !== null) {
    return {
      uploadId,
      status: 'NOT_CUT_OUT',
      previewUrl: await presignDownload('PRIVATE', upload.key, LINK_SECONDS),
      expiresAt: new Date(Date.now() + LINK_SECONDS * 1000).toISOString(),
      width: upload.width,
      height: upload.height,
      soft: isSoft(upload.width, upload.height),
      words: MENU_PHOTO_WORDS.notCutOut,
    };
  }
  const view = await statusOf(upload);
  if (!view) throw notFound('That upload');
  return view;
}

// ------------------------------------------------------------------ "Crop to a circle" (F12.5 §6.2)

const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';

/** The crop to poll. A press after a lost send queues it again; the event id drops a repeat. */
async function cropAnswer(crop: { id: string; status: string }): Promise<CropMenuPhotoResult> {
  if (crop.status === 'PENDING') await inngest.send(cropEvent(crop.id));
  return { uploadId: crop.id, status: 'CHECKING' };
}

/**
 * Makes a new upload row for the circle cut from the actor's own photo with a background and
 * queues the crop. A source is cropped once: asking again answers the same new upload.
 */
export async function cropMenuPhoto(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CropMenuPhotoResult> {
  const { uploadId: sourceId } = cropMenuPhotoInput.parse(input);
  if (actor.isDemo) throw demoReadOnly(REFUSALS.readOnly);
  if (!can(actor.role, { menu: ['update'] })) throw forbidden();

  const made = await runAs(actor, async (ctx) => {
    const source = await findUpload(ctx, sourceId);
    if (!source || !croppable(source, actor.userId, now)) return null;
    const existing = await findCropOf(ctx, sourceId);
    if (existing) return existing;
    return { id: uuidv7(), status: 'NEW', sizeBytes: source.sizeBytes };
  });
  if (!made) throw notFound('That photo');
  if (made.status !== 'NEW') return cropAnswer(made);

  try {
    await runAs(actor, (ctx) =>
      createCropUpload(ctx, {
        id: made.id,
        key: finalKey('MENU_IMAGE', made.id),
        ownerId: actor.userId,
        sizeBytes: made.sizeBytes,
        derivedFromId: sourceId,
      }),
    );
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Two presses at once: the other one made the crop.
    const crop = await runAs(actor, (ctx) => findCropOf(ctx, sourceId));
    if (!crop) throw error;
    return cropAnswer(crop);
  }
  return cropAnswer({ id: made.id, status: 'PENDING' });
}

/** The crop job: the largest centred circle of the source, public and immutable. */
export async function makeCircleCrop(uploadId: string): Promise<'ready' | 'rejected' | 'skipped'> {
  const crop = await runAsSystem('menu photo crop', (ctx) => findUpload(ctx, uploadId));
  if (!crop || crop.status !== 'PENDING' || !crop.derivedFromId) return 'skipped';
  const sourceId = crop.derivedFromId;
  const source = await runAsSystem('menu photo crop', (ctx) => findUpload(ctx, sourceId));
  // The source was cleaned up before the job ran.
  if (!source || source.status !== 'NOT_CUT_OUT') return failCircleCrop(uploadId);
  const policy = UPLOAD_POLICIES.MENU_IMAGE;
  const circle = await cropToCircle(
    await readObject('PRIVATE', source.key, policy.maxBytes),
    policy.maxDimension,
  );
  const key = finalKey('MENU_IMAGE', uploadId);
  await writeObject('PUBLIC', key, circle.data, {
    contentType: 'image/webp',
    cacheControl: IMMUTABLE,
  });
  await runAsSystem('menu photo crop', (ctx) =>
    markReady(ctx, uploadId, {
      key,
      sizeBytes: circle.data.byteLength,
      width: circle.width,
      height: circle.height,
      shape: 'circle',
    }),
  );
  return 'ready';
}

/** A crop that can't be made (retries spent): the form shows the words instead of "Cropping…". */
export async function failCircleCrop(uploadId: string): Promise<'rejected' | 'skipped'> {
  const crop = await runAsSystem('menu photo crop failed', (ctx) => findUpload(ctx, uploadId));
  if (!crop || crop.status !== 'PENDING' || !crop.derivedFromId) return 'skipped';
  await runAsSystem('menu photo crop failed', (ctx) =>
    markRejected(ctx, uploadId, { code: 'UNREADABLE', reason: MENU_PHOTO_WORDS.cropFailed }),
  );
  return 'rejected';
}

// ------------------------------------------------------------------ the daily cleanup (F12.5 §6.5)

const MAX_ROUNDS = 50;

interface Deleted {
  deleted: number;
  failed: number;
}

/** One batch, then the next while batches come back full (at most `MAX_ROUNDS`). */
async function deleteFiles(
  label: string,
  find: () => Promise<{ id: string; key: string; bucket: 'PUBLIC' | 'PRIVATE' }[]>,
  round = 0,
  so: Deleted = { deleted: 0, failed: 0 },
): Promise<Deleted> {
  const rows = await find();
  if (rows.length === 0) return so;
  const results = await Promise.allSettled(
    rows.map((row) => deleteObject(row.bucket, row.key).then(() => row.id)),
  );
  const gone = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  // Only files really deleted are marked, so a failed one is tried again next night.
  const marked = await runAsSystem(label, (ctx) => markUploadsDeleted(ctx, gone));
  const next = { deleted: so.deleted + marked, failed: so.failed + rows.length - gone.length };
  const more = gone.length > 0 && rows.length === MENU_CLEANUP_BATCH && round + 1 < MAX_ROUNDS;
  return more ? deleteFiles(label, find, round + 1, next) : next;
}

/**
 * Daily (§6.5): the files of photos removed more than 30 days ago that nothing else uses, and
 * menu photos never attached to a dish after a day. Rows are never deleted: History still names
 * them. Counts only in the log line.
 */
export async function cleanUpMenuPhotos(now = new Date()) {
  const { removedBefore, uploadedBefore } = cleanupCutoffs(now);
  const removed = await deleteFiles('menu photo cleanup', () =>
    runAsSystem('menu photo cleanup', (ctx) =>
      findRemovedMenuFiles(ctx, removedBefore, MENU_CLEANUP_BATCH),
    ),
  );
  const unattached = await deleteFiles('menu photo cleanup', () =>
    runAsSystem('menu photo cleanup', (ctx) =>
      findUnattachedMenuUploads(ctx, uploadedBefore, MENU_CLEANUP_BATCH),
    ),
  );
  const counts = {
    removedFiles: removed.deleted,
    unattachedFiles: unattached.deleted,
    failed: removed.failed + unattached.failed,
  };
  logger.info(counts, 'menu photo cleanup');
  return counts;
}

/**
 * Daily (F15 I3): blog covers and site pictures that staff uploaded and never used, a day on.
 * Their rows stay; only the files go.
 */
export async function cleanUpStaffImages(now = new Date()) {
  const { uploadedBefore } = cleanupCutoffs(now);
  const unattached = await deleteFiles('staff image cleanup', () =>
    runAsSystem('staff image cleanup', (ctx) =>
      findUnattachedStaffImages(ctx, uploadedBefore, MENU_CLEANUP_BATCH),
    ),
  );
  const counts = { unattachedFiles: unattached.deleted, failed: unattached.failed };
  logger.info(counts, 'staff image cleanup');
  return counts;
}
