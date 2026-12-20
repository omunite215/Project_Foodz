'use client';

import { Lock, ShieldAlert } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { SignOutDialog, useSignOut } from '@/components/layout/sign-out';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { GATE_TITLES, type GateKind } from './gate-text';
import { useOptionalStaffShell, useStaffShell } from './staff-shell-context';

export type { GateKind };

const BOARD_HREF: Route = '/admin/orders';
const PARTNERS_HREF: Route = '/admin/partners';
const MENU_HREF = '/admin/menu' as Route;

/*
 * The staff gate pages (F5 design 1.8): two-factor needed, no access (403), nothing here yet
 * (content editors) and order not found. One centred block, an h1 each. The two-factor gate
 * sends no order data and opens no realtime connection (A1.4).
 */

function Disc({ tone, children }: { tone: 'amber' | 'grey'; children: ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-16 items-center justify-center rounded-full',
        tone === 'amber' ? 'bg-tag-6-bg text-neutral-1' : 'bg-neutral-7 text-neutral-3',
      )}
    >
      {children}
    </span>
  );
}

function SignOutButton({ variant = 'default' }: { variant?: 'default' | 'outline' }) {
  const signOut = useSignOut();
  return (
    <>
      <Button type="button" variant={variant} size="touch" onClick={() => signOut.request()}>
        Sign out
      </Button>
      <SignOutDialog state={signOut} />
    </>
  );
}

function BackButton() {
  const router = useRouter();
  return (
    <Button
      type="button"
      variant="outline"
      size="touch"
      onClick={() => {
        if (window.history.length > 1) router.back();
        else router.push('/admin');
      }}
    >
      Back
    </Button>
  );
}

/** F12 1.1, 5.1: the kitchen goes back to its board; others go back (Taylor to campaigns). */
function PromotionsGateAction({ to }: { to: 'back' | 'campaigns' }) {
  const shell = useStaffShell();
  if (shell.user.role === 'kitchen') {
    return (
      <Button asChild size="touch">
        <Link href={BOARD_HREF}>Back to the board</Link>
      </Button>
    );
  }
  if (to === 'campaigns') {
    return (
      <Button asChild variant="outline" size="touch">
        <Link href="/admin/campaigns">Back to campaigns</Link>
      </Button>
    );
  }
  return <BackButton />;
}

/** F12.5 1.1: the kitchen goes back to its board; SUPPORT just goes back. */
function MenuGateAction() {
  const shell = useStaffShell();
  if (shell.user.role === 'kitchen') {
    return (
      <Button asChild size="touch">
        <Link href={BOARD_HREF}>Back to the board</Link>
      </Button>
    );
  }
  return <BackButton />;
}

/** F12.5 1.1: the kitchen's words point to its own Sold out button. */
function useMenuGateWords() {
  const shell = useOptionalStaffShell();
  return shell?.user.role === 'kitchen'
    ? "You don't have access to the menu editor. Mark dishes sold out with the Sold out button on the order board."
    : "You don't have access to the menu editor. Ask an admin if you need it.";
}

/** F11 1.1: the kitchen goes back to its board; a content editor just goes back. */
function UsersGateAction() {
  const shell = useStaffShell();
  if (shell.user.role === 'kitchen') {
    return (
      <Button asChild size="touch">
        <Link href={BOARD_HREF}>Back to the board</Link>
      </Button>
    );
  }
  return <BackButton />;
}

const SITE = (
  <Button asChild variant="outline" size="touch">
    <Link href="/">Go to the site</Link>
  </Button>
);

export function StaffGate({
  kind,
  titleAs = 'h1',
}: {
  kind: GateKind;
  /** The detail panel shows "Order not found" under its own heading. */
  titleAs?: 'h1' | 'h2';
}) {
  const menuWords = useMenuGateWords();
  const content = {
    twoFactor: {
      media: (
        <Disc tone="amber">
          <ShieldAlert className="size-8" />
        </Disc>
      ),
      description:
        "Staff tools ask for a code from an authenticator app every time you sign in. Your account doesn't have two-factor sign-in yet. Setting it up takes about two minutes.",
      action: (
        <div className="flex flex-wrap justify-center gap-3">
          {/* F11 4.5: setup first, on the account's Security page. */}
          <Button asChild size="touch">
            <Link href="/account/security#two-factor">Set up two-factor sign-in</Link>
          </Button>
          <SignOutButton variant="outline" />
          {SITE}
        </div>
      ),
    },
    noAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: "You don't have access to the order board. Ask an admin if you need it.",
      action: <BackButton />,
    },
    nothingHere: {
      illustration: 'noData' as const,
      description:
        'Your tools for the menu, campaigns, the blog and site pages arrive in a later update.',
      action: SITE,
    },
    partnersNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: "You don't have access to partner applications. Ask an admin if you need it.",
      action: <BackButton />,
    },
    liveMapNoAccess: {
      media: (
        <Disc tone="grey">
          <ShieldAlert className="size-8" />
        </Disc>
      ),
      description: "You don't have access to the live map. Ask an admin if you need it.",
      action: (
        <Button asChild size="touch">
          <Link href={BOARD_HREF}>Back to the board</Link>
        </Button>
      ),
    },
    supportNoAccess: {
      media: (
        <Disc tone="grey">
          <ShieldAlert className="size-8" />
        </Disc>
      ),
      description: "You don't have access to support cases. Ask an admin if you need it.",
      action: (
        <Button asChild size="touch">
          <Link href={BOARD_HREF}>Back to the board</Link>
        </Button>
      ),
    },
    usersNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: "You don't have access to users. Ask an admin if you need it.",
      action: <UsersGateAction />,
    },
    campaignsNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: "You don't have access to campaigns. Ask an admin if you need it.",
      action: <PromotionsGateAction to="back" />,
    },
    couponsNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: "You don't have access to coupons. Ask an admin if you need it.",
      action: <PromotionsGateAction to="campaigns" />,
    },
    campaignNotFound: {
      illustration: 'pageEaten' as const,
      description: 'It may have been deleted, or the address is wrong.',
      action: (
        <Button asChild size="touch">
          <Link href="/admin/campaigns">Back to campaigns</Link>
        </Button>
      ),
    },
    couponCreateNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: 'Only an admin can create coupons. Ask one if you need a new code.',
      action: (
        <Button asChild variant="outline" size="touch">
          <Link href="/admin/coupons">Back to coupons</Link>
        </Button>
      ),
    },
    adminOnlyNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: 'Only an admin can open this page. Ask one if you need it.',
      action: <BackButton />,
    },
    entryNotFound: {
      illustration: 'pageEaten' as const,
      description: 'It may be older than 13 months, or the number is wrong.',
      action: (
        <Button asChild size="touch">
          <Link href="/admin/audit">Back to the audit log</Link>
        </Button>
      ),
    },
    couponNotFound: {
      illustration: 'pageEaten' as const,
      description: 'It may have been deleted, or the address is wrong.',
      action: (
        <Button asChild size="touch">
          <Link href="/admin/coupons">Back to coupons</Link>
        </Button>
      ),
    },
    menuNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: menuWords,
      action: <MenuGateAction />,
    },
    dishNotFound: {
      illustration: 'pageEaten' as const,
      description: 'It may have been deleted, or the address is wrong.',
      action: (
        <Button asChild size="touch">
          <Link href={MENU_HREF}>Back to the menu</Link>
        </Button>
      ),
    },
    blogNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: 'The blog is for content editors and admins. Ask an admin if you need it.',
      action: <MenuGateAction />,
    },
    messagesNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description:
        'Messages and reviews are for support staff and admins. Ask an admin if you need them.',
      action: <MenuGateAction />,
    },
    messageNotFound: {
      illustration: 'pageEaten' as const,
      description: 'It may not exist, or the address is wrong.',
      action: (
        <Button asChild size="touch">
          <Link href="/admin/messages">Back to messages</Link>
        </Button>
      ),
    },
    contentNoAccess: {
      media: (
        <Disc tone="grey">
          <Lock className="size-8" />
        </Disc>
      ),
      description: "You don't have access to site content. Ask an admin if you need it.",
      action: <MenuGateAction />,
    },
    contentItemNotFound: {
      illustration: 'pageEaten' as const,
      description: 'Site content has six pages and two site texts; this address is none of them.',
      action: (
        <Button asChild size="touch">
          <Link href="/admin/content">Back to site content</Link>
        </Button>
      ),
    },
    postNotFound: {
      illustration: 'pageEaten' as const,
      description: 'It may have been deleted for good, or the address is wrong.',
      action: (
        <Button asChild size="touch">
          <Link href="/admin/blog">Back to the blog</Link>
        </Button>
      ),
    },
    accountNotFound: {
      illustration: 'pageEaten' as const,
      description: 'It may have been deleted, or the address is wrong.',
      action: (
        <Button asChild size="touch">
          <Link href="/admin/users">Back to users</Link>
        </Button>
      ),
    },
    caseNotFound: {
      illustration: 'pageEaten' as const,
      description: 'Check the number, or find the case in the queue.',
      action: (
        <Button asChild size="touch">
          <Link href="/admin/support">Back to support</Link>
        </Button>
      ),
    },
    applicationNotFound: {
      illustration: 'pageEaten' as const,
      description: 'It may have been withdrawn, or the address is wrong.',
      action: (
        <Button asChild size="touch">
          <Link href={PARTNERS_HREF}>Back to partners</Link>
        </Button>
      ),
    },
    notFound: {
      illustration: 'pageEaten' as const,
      description: 'Check the number, or find the order from the board.',
      action: (
        <Button asChild size="touch">
          <Link href={BOARD_HREF}>Back to the board</Link>
        </Button>
      ),
    },
  }[kind];

  return (
    <div className="mx-auto w-full max-w-md px-4 py-16 text-center md:py-24">
      <EmptyState
        size="page"
        titleAs={titleAs}
        title={GATE_TITLES[kind]}
        description={content.description}
        action={content.action}
        {...('media' in content ? { media: content.media } : {})}
        {...('illustration' in content ? { illustration: content.illustration } : {})}
      />
    </div>
  );
}
