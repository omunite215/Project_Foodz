import type { Route } from 'next';
import { clockTime } from '@/lib/account-text';
import type { Surface } from './categories';

/*
 * The words and addresses the bell, the inboxes and the settings share (F17 design 1-3).
 */

export const INBOX_HREF: Record<Surface, Route> = {
  store: '/account/notifications',
  staff: '/admin/notifications',
  partner: '/partner/notifications',
};

export const SETTINGS_HREF: Record<Surface, Route> = {
  store: '/account/notifications/settings',
  staff: '/admin/notifications/settings',
  partner: '/partner/notifications/settings',
};

/** "1" to "9", then "9+" (design 1.2); never "0". */
export function bellBadgeText(count: number): string {
  return count > 9 ? '9+' : String(count);
}

/** The bell's name: the count is said once, here, and the badge is hidden (design 1.1). */
export function bellLabel(count: number | null): string {
  if (!count || count < 1) return 'Notifications';
  if (count > 9) return 'Notifications, more than 9 unread';
  return `Notifications, ${count} unread`;
}

const DAY = 86_400_000;

function dayKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** "Today", "Yesterday", "Wed, Jan 6", or "Tue, Dec 29, 2025" in another year (design 2.2). */
export function dayHeading(at: Date, now: Date, timeZone: string): string {
  const key = dayKey(at, timeZone);
  if (key === dayKey(now, timeZone)) return 'Today';
  if (key === dayKey(new Date(now.getTime() - DAY), timeZone)) return 'Yesterday';
  const sameYear = key.slice(0, 4) === dayKey(now, timeZone).slice(0, 4);
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(at);
}

/** The rows of one day, in the order given (newest first). */
export function groupByDay<T extends { createdAt: string }>(
  rows: readonly T[],
  now: Date,
  timeZone: string,
): { key: string; heading: string; rows: T[] }[] {
  const groups: { key: string; heading: string; rows: T[] }[] = [];
  for (const row of rows) {
    const at = new Date(row.createdAt);
    const key = dayKey(at, timeZone);
    const last = groups.at(-1);
    if (last?.key === key) last.rows.push(row);
    else groups.push({ key, heading: dayHeading(at, now, timeZone), rows: [row] });
  }
  return groups;
}

/** "6:45 pm" in store time. */
export const noticeTime = (iso: string, timeZone: string) => clockTime(new Date(iso), timeZone);

/** What an empty inbox says on each surface (design 2.11, 6, 7). */
export const EMPTY_WORDS: Record<Surface, { title: string; description: string }> = {
  store: {
    title: 'No notifications yet',
    description:
      "When you order, we'll tell you here when the kitchen accepts it, when it's on its way and when it arrives.",
  },
  staff: {
    title: 'No notifications yet',
    description: 'Cases assigned to you, or taken over from you, show here.',
  },
  partner: {
    title: 'No notifications yet',
    description: 'Your statements, money updates and messages from Foodz show here.',
  },
};

export const RETENTION_WORDS = 'We keep notifications for 90 days.';
export const END_WORDS = "That's everything from the last 90 days.";
