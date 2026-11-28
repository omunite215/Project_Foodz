'use client';

import { LogOut } from 'lucide-react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { authPageHref, returnPathFor } from '@/lib/auth-links';
import { useMotion } from '@/lib/motion';
import { useSessionEnded } from '@/lib/session-ended';
import { cn } from '@/lib/utils';

/** "Sign in again" back to this address with its filters (design 1.5, 1.7): a full page load. */
export function useSignInAgainHref(): string {
  const pathname = usePathname();
  const search = useSearchParams();
  return authPageHref('/sign-in', returnPathFor(pathname, search));
}

/** The board keeps its F5 line; every other staff page reads F11 4.4's. */
function useSignedOutLine(): string {
  const pathname = usePathname();
  return pathname.startsWith('/admin/orders')
    ? 'Sign in again to keep the board live.'
    : 'Sign in again to keep working.';
}

function SignedOutCard({ line }: { line: string }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const href = useSignInAgainHref();

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <section
      aria-labelledby="signed-out-title"
      className="w-full max-w-sm rounded-2xl border border-neutral-6 bg-white p-6 text-center shadow-raised"
    >
      <span
        aria-hidden
        className="mx-auto flex size-16 items-center justify-center rounded-full bg-neutral-7"
      >
        <LogOut className="size-8 text-neutral-3" />
      </span>
      <h2
        ref={headingRef}
        id="signed-out-title"
        tabIndex={-1}
        className="mt-4 font-heading text-title-2 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid"
      >
        You&apos;ve been signed out
      </h2>
      <p className="mt-2 text-body-4 text-neutral-3">{line}</p>
      <Button asChild size="kitchen" className="mt-6 w-full">
        {/* A full page load: the page starts fresh after signing in. */}
        <a href={href}>Sign in again</a>
      </Button>
    </section>
  );
}

/**
 * The signed-out state (F5 design 1.7, A1.7, A12.9): the page behind is inert and dimmed, old
 * content stays faintly visible but never presented as live, and focus moves to the heading —
 * the one time a staff page moves focus by itself, because everything behind it is gone. When
 * the whole shell is covered (F11 4.4) this page-level card steps aside.
 */
export function SignedOutOverlay({ line }: { line?: string }) {
  const fallback = useSignedOutLine();
  const ended = useSessionEnded();
  if (ended) return null;
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-neutral-8/85 p-4">
      <SignedOutCard line={line ?? fallback} />
    </div>
  );
}

/**
 * F11 4.4: a staff member's session ended under any `/admin` page (a ban, a role change, staff's
 * sign-out everywhere, or a 401). One cover over the shell, sidebar included; it never says why.
 */
export function StaffSignedOutCover({ className }: { className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const line = useSignedOutLine();
  useMotion(
    (motion) => {
      if (!ref.current || motion.reduced) return;
      motion.from(ref.current, { opacity: 0, duration: 0.2, ease: 'power2.out' });
    },
    { scope: ref },
  );
  return (
    <div
      ref={ref}
      className={cn(
        'fixed inset-0 z-[60] flex items-center justify-center bg-neutral-8/85 p-4',
        className,
      )}
    >
      <SignedOutCard line={line} />
    </div>
  );
}
