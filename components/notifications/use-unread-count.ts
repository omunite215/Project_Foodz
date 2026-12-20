'use client';

import { useEffect, useRef, useState } from 'react';
import { unreadCountAction } from '@/server/modules/notifications/actions';
import { callAction } from '@/lib/action-result';
import { SURFACE_INBOX, type Surface } from '@/lib/notifications/categories';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';

/** Said by an inbox after it marks notices read here, so this tab's bell follows at once. */
export const NOTIFICATIONS_CHANGED = 'foodz:notifications-changed';

export function notificationsChanged() {
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
}

const REFRESH_GATHER_MS = 250;

/**
 * The bell's count: the server's number from the first HTML, then read again whenever a notice
 * arrives or is read (here, in another tab or on another device). Reading the count again,
 * rather than adding one, keeps it equal to the inbox's own count. A failed read keeps the last
 * number; `null` (unknown) draws no badge.
 */
export function useUnreadCount(userId: string, surface: Surface, initial: number | null) {
  const [count, setCount] = useState(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void (async () => {
        const outcome = await callAction(() => unreadCountAction({ surface }));
        if (outcome.ok) setCount(outcome.data.unread);
      })();
    }, REFRESH_GATHER_MS);
  };

  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });

  useEffect(() => {
    // Not in the first HTML (the partner app reads it here): read it once now.
    if (initial === null) latest.current();
    const onChanged = () => latest.current();
    window.addEventListener(NOTIFICATIONS_CHANGED, onChanged);
    return () => {
      window.removeEventListener(NOTIFICATIONS_CHANGED, onChanged);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [initial]);

  useChannelEvent(channels.user(userId), 'notification.created', (event) => {
    if (!event.audience || (SURFACE_INBOX[surface] as readonly string[]).includes(event.audience)) {
      refresh();
    }
  });
  useChannelEvent(channels.user(userId), 'notification.read', (event) => {
    if (event.surface === surface) refresh();
  });

  return count;
}
