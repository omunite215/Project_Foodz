import 'server-only';
import { channels } from '@/lib/realtime/channels';
import {
  type Channel,
  categoryRow,
  defaultOn,
  lockedWords,
  rowsFor,
  SURFACE_AUDIENCE,
  SURFACE_INBOX,
  type Surface,
} from '@/lib/notifications/categories';
import { decodeCursor, encodeCursor } from '@/lib/notifications/cursor';
import { type KindType, kindOf } from '@/lib/notifications/kinds';
import { isStaff } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs, runAsSystem } from '@/server/db/context';
import { AppError, demoReadOnly, forbidden } from '@/server/errors';
import { inngest, notificationEmailRequested } from '@/server/jobs/client';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { actionEmail } from '@/server/notifications/email';
import { publish } from '@/server/realtime/pusher';
import { deliverEmail } from './deliver';
import { decideNotice } from './policy';
import * as repo from './repo';
import {
  listNotificationsInput,
  markAllReadInput,
  markReadInput,
  type NotifyInput,
  notifyInput,
  saveSettingsInput,
  setSettingInput,
  surfaceInput,
} from './schema';

export const DEMO_SETTINGS_MESSAGE = "Demo accounts can't change notification settings.";

// ------------------------------------------------------------------ saving a notice

/**
 * Tells a user something happened: saved to their notification list, pushed live to any open
 * tab, and optionally emailed. Call it after the change it reports has been saved.
 */
export async function notify(input: NotifyInput): Promise<{ id: string | null }> {
  // Saved by the platform: a staff member's action often notifies someone else.
  const saved = await runAsSystem('notification', (ctx) => notifyIn(ctx, input));
  await announceNotification(saved);
  return { id: saved.skipped ? null : saved.saved.id };
}

type Parsed = ReturnType<typeof notifyInput.parse>;

export type SavedNotification =
  | {
      skipped: false;
      saved: {
        id: string;
        userId: string;
        title: string;
        body: string;
        link: string | null;
        createdAt: Date;
      };
      data: Parsed;
    }
  | { skipped: true };

/**
 * Saves a notification in the caller's transaction (F10 Q3.2: a decision and its notice commit
 * together). Announce it with `announceNotification` once the transaction has committed. The
 * one check (F17 §1.3) decides first: nothing is saved for a deleted or suspended account, a
 * staff kind for someone who isn't staff, or a notice switched off. A skip is logged with the
 * type and the reason only.
 */
export async function notifyIn(ctx: DbContext, input: NotifyInput): Promise<SavedNotification> {
  const data = notifyInput.parse(input);
  const kind = kindOf(data.type);
  const audience = kind.audience === 'account' ? null : kind.audience;
  const facts = await repo.deliveryFacts(ctx, data.userId, audience);
  const decision = decideNotice(kind, facts);
  if (decision.outcome === 'skip') {
    logger.info({ type: data.type, reason: decision.reason }, 'notice skipped');
    return { skipped: true };
  }
  const row = await repo.insertNotification(ctx, {
    userId: data.userId,
    type: data.type,
    audience: kind.audience,
    category: kind.category,
    title: data.title,
    body: data.body,
    link: data.link,
    dedupeKey: data.dedupeKey,
  });
  // A dedupe key already used: the notice exists, and nothing is announced again.
  if (!row.inserted) return { skipped: true };
  return {
    skipped: false,
    saved: {
      id: row.id,
      userId: data.userId,
      title: data.title,
      body: data.body,
      link: data.link ?? null,
      createdAt: row.createdAt,
    },
    data,
  };
}

/** Pushes a saved notification to open tabs and queues its email, after the commit. */
export async function announceNotification(notice: SavedNotification): Promise<void> {
  if (notice.skipped) return;
  const { saved, data } = notice;
  const kind = kindOf(data.type);
  const base = {
    id: saved.id,
    title: saved.title,
    body: saved.body,
    link: saved.link,
    audience: kind.audience,
    createdAt: saved.createdAt.toISOString(),
  };
  await publish(
    channels.user(saved.userId),
    'notification.created',
    data.order
      ? { ...base, type: data.type, kind: 'order', ...data.order }
      : data.partner
        ? { ...base, kind: 'partner', type: data.partner.type }
        : { ...base, type: data.type, kind: 'general' },
  );

  if (data.email) {
    try {
      // The event id makes a repeated send a no-op, so a retried caller cannot email twice.
      await inngest.send(
        notificationEmailRequested.create(
          { notificationId: saved.id },
          { id: `notification-email-${saved.id}` },
        ),
      );
    } catch (error) {
      // The notification is still in the user's list; only the email copy is missing.
      logger.error({ err: error, notificationId: saved.id }, 'could not queue notification email');
    }
  }
}

// ------------------------------------------------------------------ the inbox

const notApproved = () =>
  new AppError('NOT_APPROVED', 'Your partner notifications open once you are approved.', 403);

/**
 * Who may open which inbox: the storefront for customers and partners (staff use their own),
 * the staff inbox for staff with the permission (never the kitchen), and the partner inbox for
 * an approved partner.
 */
async function requireSurface(ctx: DbContext, actor: UserActor, surface: Surface) {
  if (surface === 'staff') {
    if (!isStaff(actor.role) || actor.role === 'kitchen') throw forbidden();
    return;
  }
  if (isStaff(actor.role)) throw forbidden();
  if (surface === 'partner') {
    const facts = await repo.deliveryFacts(ctx, actor.userId, 'partner');
    if (facts.partnerStatus !== 'APPROVED') throw notApproved();
  }
}

export interface NoticeView {
  id: string;
  type: string;
  icon: string;
  title: string;
  body: string;
  link: string | null;
  read: boolean;
  createdAt: string;
}

const toView = (row: repo.NoticeRow): NoticeView => ({
  id: row.id,
  type: row.type,
  icon: kindOf(row.type).icon,
  title: row.title,
  body: row.body,
  link: row.link,
  read: row.readAt !== null,
  createdAt: row.createdAt.toISOString(),
});

export interface NoticePage {
  rows: NoticeView[];
  /** The cursor for "Show older notifications", or null at the end. */
  next: string | null;
  unread: number;
}

export async function listNotifications(actor: UserActor, input: unknown): Promise<NoticePage> {
  const { surface, before, limit } = listNotificationsInput.parse(input);
  const inboxes = SURFACE_INBOX[surface];
  return runAs(actor, async (ctx) => {
    await requireSurface(ctx, actor, surface);
    const rows = await repo.listNotices(
      ctx,
      actor.userId,
      inboxes,
      decodeCursor(before),
      limit + 1,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      rows: page.map(toView),
      next: rows.length > limit && last ? encodeCursor({ at: last.createdAt, id: last.id }) : null,
      unread: await repo.countUnread(ctx, actor.userId, inboxes),
    };
  });
}

/** The bell's count, read by each layout on the server (so it is in the first HTML). */
export async function unreadCount(actor: UserActor, surface: Surface): Promise<number> {
  return runAs(actor, async (ctx) => {
    await requireSurface(ctx, actor, surface);
    return repo.countUnread(ctx, actor.userId, SURFACE_INBOX[surface]);
  });
}

/** The bell for a layout: null where this surface shows none (never an error). */
export async function bellCount(actor: UserActor, surface: Surface): Promise<number | null> {
  try {
    return await unreadCount(actor, surface);
  } catch (error) {
    if (error instanceof AppError) return null;
    logger.error({ err: error, surface }, 'unread count failed');
    return null;
  }
}

async function announceRead(
  userId: string,
  event: { surface: Surface; ids?: string[]; upTo?: string },
) {
  try {
    await publish(channels.user(userId), 'notification.read', event);
  } catch (error) {
    logger.error({ err: error }, 'could not announce read notices');
  }
}

/** Marks the caller's own notices read; ids belonging to anyone else change nothing (0). */
export async function markNotificationsRead(actor: UserActor, input: unknown) {
  const { surface, ids } = markReadInput.parse(input);
  const marked = await runAs(actor, async (ctx) => {
    await requireSurface(ctx, actor, surface);
    return repo.markRead(ctx, actor.userId, SURFACE_INBOX[surface], ids, new Date());
  });
  if (marked > 0) await announceRead(actor.userId, { surface, ids });
  return { marked };
}

/** Marks everything up to `upTo` (never later than now); notices after it stay unread. */
export async function markAllNotificationsRead(actor: UserActor, input: unknown) {
  const { surface, upTo } = markAllReadInput.parse(input);
  const now = new Date();
  const until = new Date(Math.min(Date.parse(upTo), now.getTime()));
  const marked = await runAs(actor, async (ctx) => {
    await requireSurface(ctx, actor, surface);
    return repo.markAllRead(ctx, actor.userId, SURFACE_INBOX[surface], until, now);
  });
  if (marked > 0) await announceRead(actor.userId, { surface, upTo: until.toISOString() });
  return { marked };
}

// ------------------------------------------------------------------ settings

export interface SettingCell {
  channel: Channel;
  /** A switch, or words for a locked cell. */
  kind: 'switch' | 'words';
  on: boolean;
  words: string;
  /** Offers by email need a confirmed address. */
  needsConfirmedEmail: boolean;
}

export interface SettingRowView {
  category: string;
  label: string;
  hint: string;
  app: SettingCell;
  email: SettingCell;
}

export interface SettingsView {
  surface: Surface;
  rows: SettingRowView[];
  emailConfirmed: boolean;
  demo: boolean;
}

const needsConfirmed = (category: string, channel: Channel) =>
  category === 'offers' && channel === 'email';

export async function notificationSettings(
  actor: UserActor,
  input: unknown,
): Promise<SettingsView> {
  const { surface } = surfaceInput.parse(input);
  const audience = SURFACE_AUDIENCE[surface];
  return runAs(actor, async (ctx) => {
    await requireSurface(ctx, actor, surface);
    const facts = await repo.deliveryFacts(ctx, actor.userId, audience);
    const cell = (category: string, channel: Channel): SettingCell => {
      const row = categoryRow(audience, category);
      const rule = row?.[channel] ?? 'never';
      const stored = facts.settings[`${category}.${channel}`];
      return {
        channel,
        kind: rule === 'switch' ? 'switch' : 'words',
        on:
          rule === 'switch'
            ? (stored ?? (row ? defaultOn(row, channel) : true))
            : rule === 'always',
        words: row ? lockedWords(row, channel) : 'Not sent',
        needsConfirmedEmail: needsConfirmed(category, channel),
      };
    };
    return {
      surface,
      rows: rowsFor(surface, actor.role).map((row) => ({
        category: row.category,
        label: row.label,
        hint: row.hint,
        app: cell(row.category, 'app'),
        email: cell(row.category, 'email'),
      })),
      emailConfirmed: facts.emailVerified,
      demo: actor.isDemo,
    };
  });
}

const settingLocked = () => new AppError('SETTING_LOCKED', "That one can't be changed.", 422);
const emailNotConfirmed = () =>
  new AppError('EMAIL_NOT_CONFIRMED', 'Confirm your email to get these.', 409);

async function applySetting(
  ctx: DbContext,
  actor: UserActor,
  change: { surface: Surface; category: string; channel: Channel; on: boolean },
  how: 'settings' | 'form',
  emailConfirmed: boolean,
) {
  const audience = SURFACE_AUDIENCE[change.surface];
  const row = rowsFor(change.surface, actor.role).find((item) => item.category === change.category);
  if (!row || row[change.channel] !== 'switch') throw settingLocked();
  if (change.on && needsConfirmed(change.category, change.channel) && !emailConfirmed) {
    throw emailNotConfirmed();
  }
  await repo.saveSetting(ctx, {
    userId: actor.userId,
    audience,
    category: change.category,
    channel: change.channel,
    on: change.on,
    how,
  });
  if (change.surface === 'staff') {
    await audit(ctx, {
      action: 'staff-notifications.changed',
      targetType: 'user',
      targetId: actor.userId,
      data: { setting: `${change.category}.${change.channel}`, on: change.on },
    });
  }
  return change.channel === 'email' && !change.on ? change.category : null;
}

/**
 * An email switched off stops its waiting emails too. The log is the platform's to write, so
 * this runs as the system once the change has committed; the send re-checks the switch anyway.
 */
async function stopWaitingEmails(userId: string, categories: (string | null)[]) {
  const stop = categories.filter((category): category is string => category !== null);
  if (stop.length === 0) return;
  await runAsSystem('stop waiting emails', async (ctx) => {
    for (const category of stop) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction, a handful of categories
      await repo.stopQueuedEmails(ctx, userId, category);
    }
  });
}

export async function setNotificationSetting(actor: UserActor, input: unknown) {
  const change = setSettingInput.parse(input);
  if (actor.isDemo) throw demoReadOnly(DEMO_SETTINGS_MESSAGE);
  const stopped = await runAs(actor, async (ctx) => {
    await requireSurface(ctx, actor, change.surface);
    const facts = await repo.deliveryFacts(ctx, actor.userId, SURFACE_AUDIENCE[change.surface]);
    return applySetting(ctx, actor, change, 'settings', facts.emailVerified);
  });
  await stopWaitingEmails(actor.userId, [stopped]);
  return { on: change.on };
}

/**
 * The no-script form (§5.2): one checkbox per switch of the surface, unchecked meaning off.
 * Only rows that changed are written; an unconfirmed address leaves offers off.
 */
export async function saveNotificationSettings(actor: UserActor, input: unknown) {
  const { surface, rows } = saveSettingsInput.parse(input);
  if (actor.isDemo) throw demoReadOnly(DEMO_SETTINGS_MESSAGE);
  const stopped: (string | null)[] = [];
  const result = await runAs(actor, async (ctx) => {
    await requireSurface(ctx, actor, surface);
    const audience = SURFACE_AUDIENCE[surface];
    const facts = await repo.deliveryFacts(ctx, actor.userId, audience);
    let changed = 0;
    for (const change of rows) {
      const row = categoryRow(audience, change.category);
      if (!row || row[change.channel] !== 'switch') continue;
      const current =
        facts.settings[`${change.category}.${change.channel}`] ?? defaultOn(row, change.channel);
      const on =
        change.on && (!needsConfirmed(change.category, change.channel) || facts.emailVerified);
      if (on === current) continue;
      stopped.push(
        // oxlint-disable-next-line no-await-in-loop -- one transaction, rows written in turn
        await applySetting(ctx, actor, { surface, ...change, on }, 'form', facts.emailVerified),
      );
      changed += 1;
    }
    return { changed };
  });
  await stopWaitingEmails(actor.userId, stopped);
  return result;
}

// ------------------------------------------------------------------ the notification email

const SETTINGS_PATH: Record<string, string> = {
  customer: '/account/notifications/settings',
  account: '/account/notifications/settings',
  partner: '/partner/notifications/settings',
  staff: '/admin/notifications/settings',
};

/** Run by the background job: the notice's email, through the one send path. */
export async function sendNotificationEmail(notificationId: string): Promise<'sent' | 'skipped'> {
  const details = await runAsSystem('notification email', (ctx) =>
    repo.emailDetails(ctx, notificationId),
  );
  if (!details) return 'skipped';
  const kind = kindOf(details.type);
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? '';
  const result = await deliverEmail({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- saved through the map
    type: details.type as KindType,
    userId: details.userId,
    idempotencyKey: `notification:${notificationId}`,
    subject: details.title,
    ref: { kind: 'notification', id: notificationId },
    build: ({ unsubscribeUrl }) =>
      actionEmail({
        heading: details.title,
        message: details.body,
        action: 'Open Foodz',
        url: new URL(details.link ?? '/', site).toString(),
        footerLinks: [
          {
            label: 'Manage your notifications',
            url: new URL(SETTINGS_PATH[kind.audience] ?? '/', site).toString(),
          },
          ...(unsubscribeUrl ? [{ label: 'Unsubscribe', url: unsubscribeUrl }] : []),
        ],
      }),
  });
  return result.outcome === 'sent' ? 'sent' : 'skipped';
}

// ------------------------------------------------------------------ the 90-day purge

export const PURGE_DAYS = 90;
export const PURGE_BATCH = 1000;

/** One step of the purge: up to 1,000 rows of one table older than 90 days; the count only. */
export async function purgeOldRows(
  table: 'notifications' | 'email_log',
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - PURGE_DAYS * 86_400_000);
  return runAsSystem('notifications purge', (ctx) =>
    repo.purgeBatch(ctx, table, cutoff, PURGE_BATCH),
  );
}
