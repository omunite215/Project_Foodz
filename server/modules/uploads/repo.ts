import 'server-only';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import type { BucketKind } from '@/server/storage/s3';
import type { UploadPurpose } from './policy';
import type { UploadRejectCode } from './schema';

const fields = {
  id: true,
  key: true,
  bucket: true,
  purpose: true,
  status: true,
  ownerId: true,
  sizeBytes: true,
  rejectedReason: true,
  rejectCode: true,
  width: true,
  height: true,
  shape: true,
  derivedFromId: true,
  createdAt: true,
} as const;

export type UploadRow = NonNullable<Awaited<ReturnType<typeof findUpload>>>;

export function createPendingUpload(
  ctx: DbContext,
  data: {
    id: string;
    key: string;
    bucket: BucketKind;
    purpose: UploadPurpose;
    ownerId: string;
    contentType: string;
    sizeBytes: number;
  },
) {
  return db(ctx).upload.create({ data, select: { id: true } });
}

/**
 * Row-level security limits private files to their owner and the platform; services still
 * check the owner themselves (F6 T4).
 */
export function findUpload(ctx: DbContext, id: string) {
  return db(ctx).upload.findUnique({ where: { id }, select: fields });
}

export function markReady(
  ctx: DbContext,
  id: string,
  data: {
    key: string;
    sizeBytes: number;
    width: number;
    height: number;
    shape?: 'cutout' | 'circle';
  },
) {
  return db(ctx).upload.update({
    where: { id },
    data: {
      key: data.key,
      sizeBytes: data.sizeBytes,
      width: data.width,
      height: data.height,
      shape: data.shape ?? null,
      status: 'READY',
      contentType: 'image/webp',
      processedAt: new Date(),
    },
    select: { id: true },
  });
}

/**
 * F12.5 (A130.3): a menu photo with a background, kept in the private bucket under its source
 * key until it is cropped or cleaned up.
 */
export function markNotCutOut(
  ctx: DbContext,
  id: string,
  data: { key: string; sizeBytes: number; width: number; height: number },
) {
  return db(ctx).upload.update({
    where: { id },
    data: {
      key: data.key,
      sizeBytes: data.sizeBytes,
      width: data.width,
      height: data.height,
      bucket: 'PRIVATE',
      status: 'NOT_CUT_OUT',
      contentType: 'image/webp',
      processedAt: new Date(),
    },
    select: { id: true },
  });
}

export function markRejected(
  ctx: DbContext,
  id: string,
  rejection: { code: UploadRejectCode; reason: string; width?: number; height?: number },
) {
  return db(ctx).upload.update({
    where: { id },
    data: {
      status: 'REJECTED',
      rejectedReason: rejection.reason,
      rejectCode: rejection.code,
      width: rejection.width,
      height: rejection.height,
      processedAt: new Date(),
    },
    select: { id: true },
  });
}

// ------------------------------------------------------------------ circle crops (F12.5 §6.2)

/** The crop already made from a source, if any (a source is cropped once). */
export function findCropOf(ctx: DbContext, sourceId: string) {
  return db(ctx).upload.findUnique({ where: { derivedFromId: sourceId }, select: fields });
}

/** The crop's own row, waiting for the job: public, the actor's, named after its source. */
export function createCropUpload(
  ctx: DbContext,
  data: { id: string; key: string; ownerId: string; sizeBytes: number; derivedFromId: string },
) {
  return db(ctx).upload.create({
    data: {
      id: data.id,
      key: data.key,
      ownerId: data.ownerId,
      sizeBytes: data.sizeBytes,
      derivedFromId: data.derivedFromId,
      bucket: 'PUBLIC',
      purpose: 'MENU_IMAGE',
      contentType: 'image/webp',
    },
    select: { id: true },
  });
}

// ------------------------------------------------------------------ the daily cleanup (F12.5 §6.5)

const fileFields = { id: true, key: true, bucket: true } as const;

/**
 * Files of photos removed before `removedBefore`, when no live or still-restorable photo uses the
 * same upload (a duplicate dish may share it) and no campaign shows it.
 */
export function findRemovedMenuFiles(ctx: DbContext, removedBefore: Date, take: number) {
  return db(ctx).upload.findMany({
    where: {
      purpose: 'MENU_IMAGE',
      status: 'READY',
      menuPhotos: {
        some: { removedAt: { lt: removedBefore } },
        none: { OR: [{ removedAt: null }, { removedAt: { gte: removedBefore } }] },
      },
      campaigns: { none: {} },
    },
    orderBy: { id: 'asc' },
    take,
    select: fileFields,
  });
}

/** Menu photos uploaded before `uploadedBefore` and never attached to a dish. */
export function findUnattachedMenuUploads(ctx: DbContext, uploadedBefore: Date, take: number) {
  return db(ctx).upload.findMany({
    where: {
      purpose: 'MENU_IMAGE',
      status: { in: ['READY', 'NOT_CUT_OUT'] },
      createdAt: { lt: uploadedBefore },
      menuPhotos: { none: {} },
      campaigns: { none: {} },
    },
    orderBy: { id: 'asc' },
    take,
    select: fileFields,
  });
}

/**
 * Blog covers and site pictures uploaded before `uploadedBefore` that nothing uses (F15 I3): no
 * post's cover, and named in no site content item's working copy or version (a restore can bring
 * an old version's picture back).
 */
export function findUnattachedStaffImages(ctx: DbContext, uploadedBefore: Date, take: number) {
  return db(ctx).$queryRaw<{ id: string; key: string; bucket: BucketKind }[]>`
    SELECT u.id::text AS id, u.key, u.bucket::text AS bucket FROM uploads u
    WHERE u.status = 'READY' AND u.created_at < ${uploadedBefore}
      AND ((u.purpose = 'BLOG_COVER'
          AND NOT EXISTS (SELECT 1 FROM blog_posts p WHERE p.cover_upload_id = u.id))
        OR (u.purpose = 'SITE_IMAGE'
          AND NOT EXISTS (SELECT 1 FROM content_pages c
            WHERE strpos(c.working_copy::text, u.id::text) > 0)
          AND NOT EXISTS (SELECT 1 FROM content_versions v
            WHERE strpos(v.content::text, u.id::text) > 0)))
    ORDER BY u.id
    LIMIT ${take}`;
}

/**
 * The row stays (History and the photo rows name it); only its file is gone. The removed photos
 * on those files stop offering Restore.
 */
export async function markUploadsDeleted(ctx: DbContext, ids: readonly string[]) {
  if (ids.length === 0) return 0;
  const { count } = await db(ctx).upload.updateMany({
    where: { id: { in: [...ids] }, status: { not: 'DELETED' } },
    data: { status: 'DELETED' },
  });
  await db(ctx).$queryRaw`SELECT app_mark_menu_photo_files_deleted(${[...ids]}::uuid[])`;
  return count;
}
