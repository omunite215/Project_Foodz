import type { PrismaClient } from '../../server/db/generated/client';

/*
 * What the dish functions check an uploaded photo's address against (F12.5 security S3): this
 * site's public storage, and whether this is production, where plain http storage is refused.
 * Written by the migrator on every seed run, from the same S3_PUBLIC_URL the site builds photo
 * addresses with.
 */

const LOOPBACK = /^(127(\.\d{1,3}){3}|localhost)$/;

export interface StorageSettings {
  photoBase: string;
  deployment: 'production' | 'local';
}

export function storageSettings(env: Record<string, string | undefined>): StorageSettings | null {
  const raw = env.S3_PUBLIC_URL?.trim();
  if (!raw) return null;
  const photoBase = raw.replace(/\/+$/, '');
  const deployment = env.FOODZ_DEPLOYMENT === 'production' ? 'production' : 'local';
  let url: URL;
  try {
    url = new URL(photoBase);
  } catch {
    throw new Error('S3_PUBLIC_URL must be an address.');
  }
  const local = url.protocol === 'http:' && LOOPBACK.test(url.hostname);
  if (url.protocol !== 'https:' && !local) {
    throw new Error('S3_PUBLIC_URL must use https, or plain http on this machine.');
  }
  if (deployment === 'production' && url.protocol !== 'https:') {
    throw new Error('S3_PUBLIC_URL must use https in production.');
  }
  return { photoBase, deployment };
}

/** Writes the settings; false when S3_PUBLIC_URL is not set (no photo can be uploaded then). */
export async function writeStorageSettings(
  prisma: PrismaClient,
  env: Record<string, string | undefined>,
): Promise<boolean> {
  const settings = storageSettings(env);
  if (!settings) return false;
  const rows = [
    { name: 'photo_base', value: settings.photoBase },
    { name: 'deployment', value: settings.deployment },
  ];
  await prisma.$transaction(
    rows.map((row) =>
      prisma.appSetting.upsert({
        where: { name: row.name },
        create: row,
        update: { value: row.value, updatedAt: new Date() },
      }),
    ),
  );
  return true;
}
