'use client';

import { Menu, PanelLeft } from 'lucide-react';
import Image from 'next/image';
import type { ReactNode } from 'react';
import { LogoLink } from '@/components/layout/logo';
import { BellLink } from '@/components/notifications/bell-link';
import { Button } from '@/components/ui/button';
import { useSidebar } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { StaffAccountMenu } from './staff-account-menu';
import { useStaffShell } from './staff-shell-context';

/*
 * The top bar of every staff page (F5 design 1.3). DOM order is the visual order: start, the
 * page's h1, the status chips, then the controls at the end. KITCHEN's logo is not a link, so
 * a stray tap never takes the tablet off the board (D4), and it is left out on phones, where
 * the h1 names the page. The chips never shrink: they are the "is this live?" signal. On the
 * narrowest phones the h1 gives way instead (an ellipsis), so the bar never makes the page wider
 * than the screen (F19 V6); from 375 px up every title fits whole.
 */

function SidebarToggle() {
  const { isMobile, state, toggleSidebar } = useSidebar();
  const label = isMobile
    ? 'Open menu'
    : state === 'expanded'
      ? 'Collapse sidebar'
      : 'Expand sidebar';
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-kitchen"
      aria-label={label}
      data-sidebar-toggle=""
      onClick={toggleSidebar}
      className="-ml-2 text-neutral-2"
    >
      {isMobile ? (
        <Menu className="size-5" aria-hidden />
      ) : (
        <PanelLeft className="size-5" aria-hidden />
      )}
    </Button>
  );
}

export function AdminTopBar({
  title,
  titleAs = 'h1',
  status,
  end,
  className,
}: {
  /** The page's h1 ("Order board", "Order 1042"); omitted where the content holds the h1. */
  title?: string;
  /** F6's application page: "Partners" as plain text, the person's name is the h1 (A18.4). */
  titleAs?: 'h1' | 'p';
  /** Store and live chips (hidden below `md`, where the toolbar carries the store chip). */
  status?: ReactNode;
  /** Controls before the account menu: sound, "Keep screen on". */
  end?: ReactNode;
  className?: string;
}) {
  const shell = useStaffShell();
  const Title = titleAs;

  return (
    <header
      className={cn(
        'sticky top-0 z-30 flex h-14 shrink-0 items-center gap-1.5 border-b border-neutral-6 bg-white px-4 md:gap-3 lg:px-6',
        className,
      )}
    >
      {shell.frame === 'sidebar' ? <SidebarToggle /> : null}
      {shell.frame === 'kitchen' ? (
        <Image
          src="/Logo/logo.svg"
          alt="Foodz"
          width={98}
          height={28}
          unoptimized
          className="h-7 w-auto shrink-0 max-md:hidden"
        />
      ) : null}
      {shell.frame === 'gate' || shell.frame === 'editor' ? (
        <LogoLink imageClassName="h-7" />
      ) : null}
      {title ? (
        <Title className="min-w-0 truncate font-heading text-body-2 text-neutral-2 tabular-nums md:text-title-2">
          {title}
        </Title>
      ) : null}
      {status ? <div className="flex shrink-0 items-center gap-2">{status}</div> : null}
      <div className="ml-auto flex shrink-0 items-center gap-1.5 md:gap-2">
        {end}
        {shell.bell ? (
          <BellLink userId={shell.bell.userId} surface="staff" initialCount={shell.bell.count} />
        ) : null}
        {shell.frame === 'sidebar' ? null : (
          <StaffAccountMenu user={shell.user} kitchen={shell.frame === 'kitchen'} />
        )}
      </div>
    </header>
  );
}
