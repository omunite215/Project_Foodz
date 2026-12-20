import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { v5 as uuidv5, v7 as uuidv7 } from 'uuid';
import type { PrismaClient } from '../../server/db/generated/client';

/*
 * F19 D9: the default sharing picture, so the home page, the blog and its tag pages all share
 * the same picture before anyone picks one in /admin/content. Drawn from the shipped bibimbap
 * cut-out (Unsplash, Nikolay Smeh; ATTRIBUTIONS.md) on the storefront's cream, 1200 by 630 as
 * link previews expect. Written to the public bucket, recorded as a ready site picture, and set
 * on "Search and sharing" only while that item has no picture: a picture staff chose stays.
 */

const NAMESPACE = '8c1d7a52-5b1e-4f0e-9a37-2f4b9d0c6e11';
export const SHARING_PICTURE = {
  id: uuidv5('upload:sharing-default', NAMESPACE),
  key: 'site/sharing-default.jpg',
  width: 1200,
  height: 630,
  alt: 'A bowl of bibimbap from the Foodz kitchen',
  credit: { source: 'UNSPLASH', author: 'Nikolay Smeh' },
} as const;

const CREAM = '#fff8ee';

/** The picture itself: the dish photo centred on cream, as a JPEG. */
export async function drawSharingPicture(): Promise<Buffer> {
  const dish = await sharp(
    await readFile(path.join(process.cwd(), 'public', 'dishes', 'bibimbap.webp')),
  )
    .resize({ width: 560, height: 560, fit: 'inside' })
    .toBuffer();
  return sharp({
    create: {
      width: SHARING_PICTURE.width,
      height: SHARING_PICTURE.height,
      channels: 3,
      background: CREAM,
    },
  })
    .composite([{ input: dish, gravity: 'center' }])
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
}

interface SearchContent {
  homeTitle: string;
  description: string;
  picture: unknown;
}

const isSearchContent = (value: unknown): value is SearchContent =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  'picture' in value &&
  'homeTitle' in value &&
  'description' in value;

/**
 * Writes the picture and puts it on "Search and sharing" when that item has none. Returns what
 * it did, or null when storage isn't configured (no picture can be served then).
 */
export async function writeSharingPicture(
  prisma: PrismaClient,
  env: Record<string, string | undefined> = process.env,
): Promise<'set' | 'kept' | null> {
  const bucket = env.S3_PUBLIC_BUCKET;
  if (!env.S3_ENDPOINT || !bucket || !env.S3_PUBLIC_URL) return null;
  const body = await drawSharingPicture();
  const s3 = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION ?? 'auto',
    forcePathStyle: true,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID ?? '',
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? '',
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: SHARING_PICTURE.key,
      Body: body,
      ContentType: 'image/jpeg',
      CacheControl: 'public, max-age=86400',
    }),
  );

  return prisma.$transaction(async (tx) => {
    const admin = await tx.user.findFirst({
      where: { role: 'admin', isDemo: false },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (!admin) return 'kept';
    await tx.upload.upsert({
      where: { id: SHARING_PICTURE.id },
      create: {
        id: SHARING_PICTURE.id,
        key: SHARING_PICTURE.key,
        bucket: 'PUBLIC',
        purpose: 'SITE_IMAGE',
        status: 'READY',
        ownerId: admin.id,
        contentType: 'image/jpeg',
        sizeBytes: body.length,
        width: SHARING_PICTURE.width,
        height: SHARING_PICTURE.height,
        processedAt: new Date(),
      },
      update: { status: 'READY', sizeBytes: body.length },
    });

    const page = await tx.contentPage.findUnique({
      where: { slug: 'search-and-sharing' },
      select: {
        id: true,
        title: true,
        hasChanges: true,
        publishedVersion: { select: { content: true } },
      },
    });
    const live = page?.publishedVersion?.content;
    if (!page || !isSearchContent(live) || live.picture !== null) return 'kept';
    const content = {
      homeTitle: live.homeTitle,
      description: live.description,
      picture: {
        uploadId: SHARING_PICTURE.id,
        alt: SHARING_PICTURE.alt,
        credit: { ...SHARING_PICTURE.credit },
      },
    };
    const versionId = uuidv7();
    await tx.contentVersion.create({
      data: {
        id: versionId,
        pageId: page.id,
        // The next number for the page (trigger content_version_rules).
        version: 0,
        title: page.title,
        content,
        publishedAt: new Date(),
        how: 'SEED',
      },
    });
    await tx.contentPage.update({
      where: { id: page.id },
      data: {
        publishedVersionId: versionId,
        ...(page.hasChanges ? {} : { workingCopy: content, version: { increment: 1 } }),
      },
    });
    return 'set';
  });
}
