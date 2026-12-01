'use client';

import { useRef, useState } from 'react';
import { type StepUpMethod, StepUpField } from '@/components/board/dialogs/step-up-field';
import type { ActionFailure } from '@/lib/action-result';
import { announce } from '@/lib/announce';

/*
 * The code step every F10 money action shares (design 3.24, A82.1): shown from the start when the
 * opening says so, or with focus when an action answers STEP_UP_REQUIRED. Rejecting, asking,
 * replying, notes, dismissing and warning never ask.
 */

export const MONEY_HINT = 'We ask for a code before giving money back, at most every 10 minutes.';
export const SUSPEND_HINT =
  'We ask for a code before changing who can deliver, at most every 10 minutes.';
export const PAY_HINT =
  'We ask for a code before changing what a partner is owed, at most every 10 minutes.';

export function useStepUp(initiallyShown: boolean) {
  const [shown, setShown] = useState(initiallyShown);
  const [method, setMethod] = useState<StepUpMethod>('totp');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  return {
    shown,
    /** Five wrong codes: the action is blocked with the lock line (F5 3.3). */
    locked,
    show: () => setShown(true),
    /** What the action takes: the code once the field shows. */
    payload: () => (shown && code.trim() !== '' ? { stepUp: { method, code } } : {}),
    /** Handles the code refusals; true when the failure was one of them. */
    handle(failure: ActionFailure): boolean {
      if (failure.code === 'STEP_UP_REQUIRED') {
        setShown(true);
        requestAnimationFrame(() => {
          inputRef.current?.focus();
          announce('Enter a code from your authenticator app to continue.');
        });
        return true;
      }
      if (failure.code === 'STEP_UP_INVALID') {
        setError(failure.fieldErrors?.stepUp?.[0] ?? failure.message);
        requestAnimationFrame(() => inputRef.current?.focus());
        return true;
      }
      if (failure.code === 'STEP_UP_LOCKED') {
        setLocked(true);
        setError(failure.message);
        return true;
      }
      return false;
    },
    field: (hint: string) =>
      shown ? (
        <StepUpField
          method={method}
          value={code}
          error={error}
          disabled={locked}
          inputRef={inputRef}
          hint={hint}
          onChange={(next) => {
            setCode(next);
            setError(null);
          }}
          onSwap={() => {
            setMethod((current) => (current === 'totp' ? 'backup' : 'totp'));
            setCode('');
          }}
        />
      ) : null,
  };
}
