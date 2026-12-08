'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { FormAlert } from '@/components/forms/form-alert';
import { SignInAgain } from '@/components/forms/sign-in-again';
import type { ActionFailure } from '@/lib/action-result';
import { isCloseOnly, refusalText } from '@/lib/admin/users-text';
import { returnPathFor } from '@/lib/auth-links';

/*
 * The alert at the top of an F11 dialog (design 3.1): races and refusals turn the dialog into
 * "Close" with an info alert in the server's words; limits and other failures are errors; a 401
 * reads F2's "You've been signed out." with its sign-in link, and nothing was written.
 */

export interface DialogAlertState {
  text: string;
  variant: 'error' | 'info' | 'warning';
  closeOnly: boolean;
  signIn: boolean;
}

export const SIGNED_OUT_SAVE = "You've been signed out. Sign in again to save your changes.";

export function useDialogAlert() {
  const [alert, setAlert] = useState<DialogAlertState | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const search = useSearchParams();
  const focus = () => requestAnimationFrame(() => ref.current?.focus());
  return {
    alert,
    closeOnly: alert?.closeOnly ?? false,
    clear: () => setAlert(null),
    set(next: DialogAlertState) {
      setAlert(next);
      focus();
    },
    /** A failed action as the dialog shows it. */
    show(failure: ActionFailure) {
      if (failure.code === 'UNAUTHENTICATED') {
        setAlert({ text: SIGNED_OUT_SAVE, variant: 'error', closeOnly: false, signIn: true });
      } else if (isCloseOnly(failure)) {
        setAlert({ text: refusalText(failure), variant: 'info', closeOnly: true, signIn: false });
      } else {
        setAlert({ text: refusalText(failure), variant: 'error', closeOnly: false, signIn: false });
      }
      focus();
    },
    node: (
      <div ref={ref} tabIndex={-1} className="focus:outline-none">
        {alert ? (
          <FormAlert
            variant={alert.variant}
            action={
              alert.signIn ? (
                <SignInAgain returnPath={returnPathFor(pathname, search)} />
              ) : undefined
            }
          >
            {alert.text}
          </FormAlert>
        ) : null}
      </div>
    ),
  };
}
