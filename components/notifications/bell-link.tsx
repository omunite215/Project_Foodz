'use client';

import { Bell } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { announce } from '@/lib/announce';
import type { Surface } from '@/lib/notifications/categories';
import { bellBadgeText, bellLabel, INBOX_HREF } from '@/lib/notifications/text';
import { cn } from '@/lib/utils';
import { useUnreadCount } from './use-unread-count';

/*
 * The bell (F17 design 1.1, 1.2, 6, 7): a link to the inbox, with the unread count as the cart's
 * badge. The count is in the link's name, so the badge is hidden from screen readers; a rise
 * while the page is open is said once, politely (never on the inbox itself, which says the new
 * notice instead). The badge never animates, never reads "0" and never shows an error.
 */

const LOOKS = {
  // The storefront header's 44 px icon slots (SearchLink, CartButton).
  store: 'size-11 text-neutral-2 hover:bg-neutral-7 active:bg-neutral-6 focus-visible:outline-ring',
  // The staff top bar's controls.
  staff: 'size-11 text-neutral-2 hover:bg-neutral-7 focus-visible:outline-ring',
  // The partner status header: its own colours, on green or grey.
  partner: 'size-12 text-current hover:bg-white/10 focus-visible:outline-current',
} as const;

export function BellBadge({ count }: { count: number }) {
  return (
    <span
      aria-hidden
      data-bell-badge=""
      className="absolute -top-0.5 -right-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-strong px-1 text-caption font-semibold text-white tabular-nums"
    >
      {bellBadgeText(count)}
    </span>
  );
}

export function BellLink({
  userId,
  surface,
  initialCount,
  className,
}: {
  userId: string;
  surface: Surface;
  /** From the layout's session read; null when it couldn't be read (no badge). */
  initialCount: number | null;
  className?: string;
}) {
  const count = useUnreadCount(userId, surface, initialCount);
  const pathname = usePathname();
  const href = INBOX_HREF[surface];
  const onInbox = pathname === href;
  const shown = useRef(count);

  useEffect(() => {
    const before = shown.current;
    shown.current = count;
    if (onInbox || count === null || before === null || count <= before) return;
    announce(count > 9 ? 'More than 9 unread notifications' : `${count} unread notifications`);
  }, [count, onInbox]);

  return (
    <Link
      href={href}
      aria-label={bellLabel(count)}
      aria-current={onInbox ? 'page' : undefined}
      data-notification-bell={surface}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-full outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid',
        LOOKS[surface],
        className,
      )}
    >
      <Bell className="size-6" aria-hidden />
      {count && count > 0 ? <BellBadge count={count} /> : null}
    </Link>
  );
}
