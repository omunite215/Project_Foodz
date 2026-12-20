'use server';

import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import type { Surface } from '@/lib/notifications/categories';
import { unsubscribeQuery } from '@/lib/notifications/unsubscribe-flow';
import { networkOf } from '@/server/client-ip';
import { publicAction, userAction } from '@/server/action';
import { needsAttention } from './attention';
import { settingsFromForm } from './form';
import { surfaceSchema } from './schema';
import {
  DEMO_SETTINGS_MESSAGE,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  notificationSettings,
  saveNotificationSettings,
  setNotificationSetting,
  unreadCount,
} from './service';
import { unsubscribe } from './unsubscribe';

const read = { permission: { notification: ['read-own'] }, write: false } as const;

export const listNotificationsAction = userAction
  .metadata({ name: 'notifications.list', ...read, rateLimit: 'notifications.read' })
  .inputSchema(z.unknown())
  .action(async ({ parsedInput, ctx }) => listNotifications(ctx.actor, parsedInput));

export const unreadCountAction = userAction
  .metadata({ name: 'notifications.unread', ...read, rateLimit: 'notifications.read' })
  .inputSchema(z.object({ surface: surfaceSchema }).strict())
  .action(async ({ parsedInput, ctx }) => ({
    unread: await unreadCount(ctx.actor, parsedInput.surface),
  }));

// `write: false`: marking read changes nothing anyone else sees, so the demo may do it.
export const markNotificationsReadAction = userAction
  .metadata({
    name: 'notifications.mark',
    permission: { notification: ['update-own'] },
    write: false,
    rateLimit: 'notifications.mark',
  })
  .inputSchema(z.unknown())
  .action(async ({ parsedInput, ctx }) => markNotificationsRead(ctx.actor, parsedInput));

export const markAllNotificationsReadAction = userAction
  .metadata({
    name: 'notifications.markAll',
    permission: { notification: ['update-own'] },
    write: false,
    rateLimit: 'notifications.mark',
  })
  .inputSchema(z.unknown())
  .action(async ({ parsedInput, ctx }) => markAllNotificationsRead(ctx.actor, parsedInput));

export const notificationSettingsAction = userAction
  .metadata({ name: 'notifications.settings', ...read, rateLimit: 'notifications.read' })
  .inputSchema(z.unknown())
  .action(async ({ parsedInput, ctx }) => notificationSettings(ctx.actor, parsedInput));

const write = {
  permission: { notification: ['update-own'] },
  write: true,
  demoMessage: DEMO_SETTINGS_MESSAGE,
  rateLimit: 'notifications.settings',
} as const;

export const setNotificationSettingAction = userAction
  .metadata({ name: 'notifications.setSetting', ...write })
  .inputSchema(z.unknown())
  .action(async ({ parsedInput, ctx }) => setNotificationSetting(ctx.actor, parsedInput));

export const saveNotificationSettingsAction = userAction
  .metadata({ name: 'notifications.saveSettings', ...write })
  .inputSchema(z.instanceof(FormData))
  .action(async ({ parsedInput, ctx }) => {
    const input = settingsFromForm(parsedInput, ctx.actor.role);
    const { changed } = await saveNotificationSettings(ctx.actor, input);
    return { surface: input.surface, changed };
  });

const SETTINGS_PAGE: Record<Surface, string> = {
  store: '/account/notifications/settings',
  staff: '/admin/notifications/settings',
  partner: '/partner/notifications/settings',
};

/**
 * The settings form before scripts (F17 §5.2): posted as a plain form, answered with the page
 * again, saying "Saved" or why not.
 */
export async function submitNotificationSettings(form: FormData): Promise<void> {
  const parsed = surfaceSchema.safeParse(form.get('surface'));
  const page = SETTINGS_PAGE[parsed.success ? parsed.data : 'store'];
  const result = await saveNotificationSettingsAction(form);
  const code = result?.serverError?.code;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the settings pages, with a query
  redirect((result?.data ? `${page}?saved=1` : `${page}?error=${code ?? 'INTERNAL'}`) as Route);
}

/** The unsubscribe page's button (F17 §7.3): anyone with the link, no sign-in. */
export const unsubscribeAction = publicAction
  .metadata({ name: 'notifications.unsubscribe', write: true })
  .inputSchema(z.object({ token: z.string().max(200) }).strict())
  .action(async ({ parsedInput, ctx }) =>
    unsubscribe(parsedInput.token, networkOf(ctx.request.ip), 'unsubscribe'),
  );

/** The same button as a plain form: the page again, now saying done (or why not). */
export async function submitUnsubscribe(form: FormData): Promise<void> {
  const raw = form.get('token');
  const token = typeof raw === 'string' ? raw.slice(0, 200) : '';
  const result = await unsubscribeAction({ token });
  const page = `/unsubscribe/${encodeURIComponent(token)}`;
  // Security review L1: "done" only when the server said so; an error says it didn't work.
  const query = unsubscribeQuery(result);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the token page, with a query
  redirect((query ? `${page}?${query}` : page) as Route);
}

export const needsAttentionAction = userAction
  .metadata({
    name: 'attention.read',
    permission: { attention: ['read'] },
    write: false,
    rateLimit: 'attention.read',
  })
  .action(async ({ ctx }) => needsAttention(ctx.actor));
