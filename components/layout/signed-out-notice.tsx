'use client';

import { useQueryClient } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import Image from 'next/image';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { authPageHref, returnPathFor } from '@/lib/auth-links';
import { forgetCheckout } from '@/lib/checkout-storage';
import { useEndCartSession } from '@/lib/data/cart';
import { forgetEmail } from '@/lib/email-handoff';
import { forgetDrafts } from '@/lib/form-draft';
import { useMotion } from '@/lib/motion';
import { forgetApplyDrafts } from '@/lib/partner/draft';

/*
 * The customer's signed-out notice (F11 design 6.1, S1.1, A96.1, A97.3): an opaque cover over
 * whatever page is open, after a ban, a role change or staff's "Sign out of all devices". Before
 * it draws, the cart, the drafts, the carried email and every cached account and order read go,
 * so nothing of the session stays on screen or in memory. It never says why.
 */

const HOME = '/';
const MENU = '/menu';

/** Everything behind the cover is inert while it shows (it never closes; the links reload). */
function useInertSiblings(cover: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    let own: Element | null = cover.current;
    while (own && own.parentElement !== document.body) own = own.parentElement;
    const others = [...document.body.children].filter(
      (element): element is HTMLElement => element instanceof HTMLElement && element !== own,
    );
    for (const element of others) element.inert = true;
    return () => {
      for (const element of others) element.inert = false;
    };
  }, [cover]);
}

export function SignedOutNotice() {
  const queryClient = useQueryClient();
  const endCart = useEndCartSession();
  const pathname = usePathname();
  const search = useSearchParams();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const coverRef = useRef<HTMLDivElement>(null);
  const [returnPath] = useState(() => returnPathFor(pathname, search));

  // Forget first, then draw (design 6.1, open item 6).
  useEffect(() => {
    endCart();
    forgetDrafts();
    forgetApplyDrafts();
    forgetCheckout();
    forgetEmail();
    queryClient.clear();
    headingRef.current?.focus();
    // Once: the session doesn't come back without a page load.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useInertSiblings(coverRef);

  useMotion(
    (motion) => {
      if (!coverRef.current || motion.reduced) return;
      motion.from(coverRef.current, { opacity: 0, duration: 0.2, ease: 'power2.out' });
    },
    { scope: coverRef },
  );

  return (
    <div ref={coverRef} className="fixed inset-0 z-[70] overflow-y-auto bg-neutral-8">
      <div className="h-18 border-b border-neutral-6">
        <div className="mx-auto flex h-full max-w-[1440px] items-center px-6 md:px-12 xl:px-[72px]">
          <a href={HOME} aria-label="Foodz home" className="inline-flex min-h-11 items-center">
            <Image
              src="/Logo/logo.svg"
              alt=""
              width={140}
              height={40}
              unoptimized
              className="h-9 w-auto"
            />
          </a>
        </div>
      </div>
      <section
        aria-labelledby="signed-out-notice-title"
        className="mx-auto max-w-[480px] px-4 py-16 text-center md:py-24"
      >
        <span
          aria-hidden
          className="mx-auto flex size-16 items-center justify-center rounded-full bg-neutral-7"
        >
          <LogOut className="size-8 text-neutral-3" />
        </span>
        <h1
          ref={headingRef}
          id="signed-out-notice-title"
          tabIndex={-1}
          className="mt-6 font-heading text-h4 text-neutral-1 outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid"
        >
          You&apos;ve been signed out
        </h1>
        <p className="mt-3 text-body-4 text-neutral-3">We emptied your cart on this device.</p>
        <div className="mt-8 flex flex-col gap-3 md:flex-row md:justify-center">
          <Button asChild size="touch">
            <a href={authPageHref('/sign-in', returnPath)}>Sign in again</a>
          </Button>
          <Button asChild variant="outline" size="touch" className="bg-white">
            <a href={MENU}>Go to the menu</a>
          </Button>
        </div>
      </section>
    </div>
  );
}
