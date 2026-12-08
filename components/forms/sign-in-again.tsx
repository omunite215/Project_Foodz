'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { sessionEndedHref } from '@/lib/auth-links';
import { forgetEmail } from '@/lib/email-handoff';

/**
 * "Sign in" under "You've been signed out. Sign in again to save your changes." (S2.12). It is a
 * full page load, not a move within the app: this tab still draws the ended session's header and
 * notices, and only a fresh page shows the signed-out state. The form's draft waits in
 * sessionStorage, which a page load keeps.
 *
 * It shows only once an action found the session over, and an ended session reads as signed out
 * without the page being redrawn (F11), so the session watch never sees it end. The email the
 * sign-in forms carry goes here instead: it must not outlive its session (S2.2).
 */
export function SignInAgain({ returnPath }: { returnPath: string }) {
  useEffect(() => forgetEmail(), []);
  return (
    <Button asChild variant="outline" size="touch" className="bg-white">
      <a href={sessionEndedHref(returnPath)}>Sign in</a>
    </Button>
  );
}
