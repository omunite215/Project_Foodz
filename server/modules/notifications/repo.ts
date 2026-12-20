import 'server-only';
import { v7 as uuid } from 'uuid';
import type { Cursor } from '@/lib/notifications/cursor';
import type { Channel, SettingAudience } from '@/lib/notifications/categories';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import { Prisma } from '@/server/db/generated/client';
import type { DeliveryFacts } from './policy';

type Inbox = 'customer' | 'partner' | 'staff' | 'account';

const listFields = {
  id: true,
  type: true,
  audience: true,
  category: true,
  title: true,
  body: true,
  link: true,
  readAt: true,
  createdAt: true,
} as const;

export type NoticeRow = Prisma.NotificationGetPayload<{ select: typeof listFields }>;

/**
 * Everything the one check reads (F17 §1.3), in one go. Settings are the account's stored
 * switches for that audience; a reader that can't see them (a staff transaction notifying a
 * customer) gets the defaults, which only matters for switchable notices, all sent as system.
 */
export async function deliveryFacts(
  ctx: DbContext,
  userId: string,
  audience: SettingAudience | null,
  suppressedHash?: (email: string) => Buffer,
): Promise<DeliveryFacts & { email: string | null; name: string | null }> {
  const user = await db(ctx).user.findUnique({
    where: { id: userId },
    select: {
      email: true,
      name: true,
      role: true,
      isDemo: true,
      banned: true,
      deletedAt: true,
      emailVerified: true,
      partner: { select: { status: true } },
    },
  });
  const settings = audience
    ? await db(ctx).notificationSetting.findMany({
        where: { userId, audience },
        select: { category: true, channel: true, on: true },
      })
    : [];
  const suppressed =
    user && suppressedHash
      ? (await db(ctx).emailSuppression.count({
          where: { addressHash: new Uint8Array(suppressedHash(user.email)) },
        })) > 0
      : false;
  return {
    exists: user !== null,
    email: user?.email ?? null,
    name: user?.name ?? null,
    role: user?.role ?? 'customer',
    isDemo: user?.isDemo ?? false,
    deleted: Boolean(user?.deletedAt),
    banned: user?.banned === true,
    emailVerified: user?.emailVerified ?? false,
    partnerStatus: user?.partner?.status ?? null,
    settings: Object.fromEntries(settings.map((row) => [`${row.category}.${row.channel}`, row.on])),
    suppressed,
  };
}

/**
 * Inserts without RETURNING (§2.1), so a staff transaction can save someone else's notice
 * under the SELECT policy; a duplicate dedupe key inserts nothing (count 0).
 */
export async function insertNotification(
  ctx: DbContext,
  data: {
    userId: string;
    type: string;
    audience: Inbox;
    category: string;
    title: string;
    body: string;
    link?: string;
    dedupeKey?: string;
  },
): Promise<{ id: string; createdAt: Date; inserted: boolean }> {
  const id = uuid();
  const createdAt = new Date();
  const { count } = await db(ctx).notification.createMany({
    data: [{ id, createdAt, ...data }],
    skipDuplicates: true,
  });
  return { id, createdAt, inserted: count > 0 };
}

/** The caller's notices in these inboxes, newest first, from before the cursor. */
export function listNotices(
  ctx: DbContext,
  userId: string,
  inboxes: readonly Inbox[],
  before: Cursor | null,
  take: number,
) {
  return db(ctx).notification.findMany({
    where: {
      userId,
      audience: { in: [...inboxes] },
      ...(before && {
        OR: [{ createdAt: { lt: before.at } }, { createdAt: before.at, id: { lt: before.id } }],
      }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
    select: listFields,
  });
}

export function countUnread(ctx: DbContext, userId: string, inboxes: readonly Inbox[]) {
  return db(ctx).notification.count({
    where: { userId, audience: { in: [...inboxes] }, readAt: null },
  });
}

export async function markRead(
  ctx: DbContext,
  userId: string,
  inboxes: readonly Inbox[],
  ids: string[],
  at: Date,
) {
  const result = await db(ctx).notification.updateMany({
    where: { id: { in: ids }, userId, audience: { in: [...inboxes] }, readAt: null },
    data: { readAt: at },
  });
  return result.count;
}

/** Everything unread up to `upTo`; notices that arrive after it stay unread. */
export async function markAllRead(
  ctx: DbContext,
  userId: string,
  inboxes: readonly Inbox[],
  upTo: Date,
  at: Date,
) {
  const result = await db(ctx).notification.updateMany({
    where: { userId, audience: { in: [...inboxes] }, readAt: null, createdAt: { lte: upTo } },
    data: { readAt: at },
  });
  return result.count;
}

// ------------------------------------------------------------------ settings

export function storedSettings(ctx: DbContext, userId: string, audience: SettingAudience) {
  return db(ctx).notificationSetting.findMany({
    where: { userId, audience },
    select: { category: true, channel: true, on: true },
  });
}

/** Latest wins: one row per switch, written only when someone changes it. */
export async function saveSetting(
  ctx: DbContext,
  row: {
    userId: string;
    audience: SettingAudience;
    category: string;
    channel: Channel;
    on: boolean;
    how: 'settings' | 'form' | 'unsubscribe' | 'one-click';
  },
) {
  const { userId, audience, category, channel, on, how } = row;
  const changedAt = new Date();
  await db(ctx).notificationSetting.upsert({
    where: { userId_audience_category_channel: { userId, audience, category, channel } },
    create: { userId, audience, category, channel, on, how, changedAt },
    update: { on, how, changedAt },
  });
}

/** Turning an email switch off stops that category's emails still waiting. */
export async function stopQueuedEmails(ctx: DbContext, userId: string, category: string) {
  const result = await db(ctx).emailLog.updateMany({
    where: { userId, category, status: 'QUEUED' },
    data: { status: 'NOT_SENT', notSentReason: 'switched-off' },
  });
  return result.count;
}

export function userExists(ctx: DbContext, userId: string) {
  return db(ctx).user.findUnique({
    where: { id: userId },
    select: { deletedAt: true, isDemo: true, email: true },
  });
}

// ------------------------------------------------------------------ the email log

export async function queueEmailLog(
  ctx: DbContext,
  row: {
    userId: string;
    kind: string;
    category: string;
    subject: string;
    maskedTo: string;
    idempotencyKey: string;
    refKind?: string;
    refId?: string;
  },
) {
  await db(ctx).emailLog.createMany({ data: [{ id: uuid(), ...row }], skipDuplicates: true });
  return db(ctx).emailLog.findUniqueOrThrow({
    where: { idempotencyKey: row.idempotencyKey },
    select: { id: true, status: true, attempts: true },
  });
}

export async function finishEmailLog(
  ctx: DbContext,
  id: string,
  outcome:
    | { status: 'SENT'; providerMessageId: string | null }
    | { status: 'NOT_SENT'; reason: string }
    | { status: 'QUEUED'; attempts: number },
) {
  await db(ctx).emailLog.update({
    where: { id },
    data:
      outcome.status === 'SENT'
        ? { status: 'SENT', sentAt: new Date(), providerMessageId: outcome.providerMessageId }
        : outcome.status === 'NOT_SENT'
          ? { status: 'NOT_SENT', notSentReason: outcome.reason }
          : { attempts: outcome.attempts },
  });
}

export async function markAlsoEmailed(ctx: DbContext, notificationId: string) {
  await db(ctx).notification.updateMany({
    where: { id: notificationId },
    data: { alsoEmailed: true },
  });
}

/** What the notification email needs: the message, its type and its account. */
export function emailDetails(ctx: DbContext, notificationId: string) {
  return db(ctx).notification.findUnique({
    where: { id: notificationId },
    select: { userId: true, type: true, title: true, body: true, link: true },
  });
}

export function recipientOf(ctx: DbContext, userId: string) {
  return db(ctx).user.findUnique({ where: { id: userId }, select: { email: true, name: true } });
}

// ------------------------------------------------------------------ the purge

const PURGE_TABLES = {
  notifications: Prisma.sql`notifications`,
  email_log: Prisma.sql`email_log`,
} as const;
const PURGE_COLUMN = {
  notifications: Prisma.sql`created_at`,
  email_log: Prisma.sql`queued_at`,
} as const;

/** Deletes up to `batch` rows older than the cutoff; the count only. */
export async function purgeBatch(
  ctx: DbContext,
  table: keyof typeof PURGE_TABLES,
  cutoff: Date,
  batch: number,
): Promise<number> {
  return db(ctx).$executeRaw`
    DELETE FROM ${PURGE_TABLES[table]} WHERE id IN (
      SELECT id FROM ${PURGE_TABLES[table]}
      WHERE ${PURGE_COLUMN[table]} < ${cutoff}::timestamp(3)
      ORDER BY ${PURGE_COLUMN[table]}, id
      LIMIT ${batch}
    )`;
}
