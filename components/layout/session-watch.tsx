'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { onAuthEvent } from '@/lib/auth-channel';
import { isAuthPage } from '@/lib/auth-links';
import { forgetCheckout } from '@/lib/checkout-storage';
import { useCartSession } from '@/lib/data/cart';
import { forgetEmail } from '@/lib/email-handoff';
import { forgetDrafts, hasUnsavedChanges, onUnsavedChangesSettled } from '@/lib/form-draft';
import { forgetApplyDrafts } from '@/lib/partner/draft';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import {
  isSessionEnded,
  markSessionEnded,
  setSessionStart,
  useSessionEnded,
} from '@/lib/session-ended';
import { forgetTwoFactorStep } from '@/lib/two-factor-carry';
import { SessionToast, showSessionToast, SIGNED_OUT_ELSEWHERE_TEXT } from './session-toast';
import { SignedOutNotice } from './signed-out-notice';

/**
 * The email the sign-in forms carry belongs to the person who typed it. Once their session is
 * over, the next person here must not find it (S2.2). On the sign-in pages themselves it is in
 * use (a reset hands it to the sign-in form), so it stays there.
 */
function forgetCarriedEmail() {
  if (!isAuthPage(window.location.pathname)) forgetEmail();
}

/**
 * Keeps this tab in step with the session (S5.8, S5.10, S3.2):
 * - a cart kept for a session that has since ended is emptied, and the person is told;
 * - when another tab signs in, signs out or confirms the email, this one re-reads the page;
 * - while the email is waiting for confirmation, returning to the tab re-reads it too.
 *
 * A form with unsaved changes holds those re-reads back: on an account page, re-reading after
 * the session ended would send the person to sign in and wipe what they typed. The re-read waits
 * until no form holds changes (saved, or left for another page), so the person's next action
 * shows the signed-out state, and Save keeps the typing for after signing in (S2.12).
 */
export function SessionWatch({
  sessionKey,
  userId = null,
  sessionStartedAt = null,
  refreshOnReturn,
}: {
  /** An opaque key for the signed-in session (never its token); null when signed out. */
  sessionKey: string | null;
  /** The signed-in person's own id, for their own channel's `session.ended` (F11 Y3). */
  userId?: string | null;
  /** When this session began, so an older `session.ended` is ignored. */
  sessionStartedAt?: string | null;
  refreshOnReturn: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const refreshHeld = useRef(false);
  const ended = useSessionEnded();

  // F11 6.1: a ban, a role change or staff's sign-out everywhere ends this session. The
  // storefront's notice replaces F2's toast for these (conflict 7); staff and partner pages draw
  // their own covers from the same flag.
  useCartSession(
    sessionKey,
    () => {
      if (!ended) showSessionToast(SIGNED_OUT_ELSEWHERE_TEXT);
    },
    forgetCarriedEmail,
  );
  setSessionStart(sessionStartedAt);
  useChannelEvent(userId ? channels.user(userId) : null, 'session.ended', (event) =>
    markSessionEnded(event.at),
  );
  // F11 B1: the customer's notice belongs to storefront pages only, never to the sign-in pages
  // (a courier sent there from the app must not read "We emptied your cart").
  const storefront =
    !pathname.startsWith('/admin') && !pathname.startsWith('/partner') && !isAuthPage(pathname);

  useEffect(() => {
    const refreshWhenSafe = () => {
      // After the session ended, the open page holds its cover until the person acts (F11 B1).
      if (isSessionEnded()) return;
      if (hasUnsavedChanges()) refreshHeld.current = true;
      else router.refresh();
    };
    const stopWatching = onUnsavedChangesSettled(() => {
      if (!refreshHeld.current || isSessionEnded()) return;
      refreshHeld.current = false;
      router.refresh();
    });
    const stopListening = onAuthEvent((type) => {
      if (type === 'signed-out') {
        // Signed out on purpose in another tab: this tab's drafts, carried email and checkout
        // choices (note, tip, the order just placed) go too.
        forgetDrafts();
        forgetApplyDrafts();
        forgetCarriedEmail();
        forgetCheckout();
        forgetTwoFactorStep();
      }
      refreshWhenSafe();
    });
    const onVisible = () => {
      if (refreshOnReturn && document.visibilityState === 'visible') refreshWhenSafe();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopWatching();
      stopListening();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshOnReturn, router]);

  return (
    <>
      <SessionToast />
      {ended && storefront ? <SignedOutNotice /> : null}
    </>
  );
}
