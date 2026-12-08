'use client';

import { useRef, useState } from 'react';
import { FormAlert } from '@/components/forms/form-alert';
import type { ActionFailure } from '@/lib/action-result';
import { limitWords } from '@/lib/admin/dialog-text';

/*
 * The case dialogs' shared failure line: the code step's answer, a race (close only) or the
 * server's words, focused when it appears.
 */

/** Shared failure handling: the code step, a race (close only), or the server's words. */
export function useFailure() {
  const [alert, setAlert] = useState<{
    text: string;
    closeOnly: boolean;
    variant: 'info' | 'error';
  } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  return {
    alert,
    show(failure: ActionFailure) {
      const words =
        typeof failure.details?.words === 'string' ? failure.details.words : failure.message;
      const race = failure.code === 'CASE_CHANGED' || failure.code === 'CASE_HELD';
      setAlert({
        text: limitWords(failure.code, words),
        closeOnly: race && failure.details?.closeOnly !== false,
        variant: race ? 'info' : 'error',
      });
      requestAnimationFrame(() => ref.current?.focus());
    },
    node: (
      <div ref={ref} tabIndex={-1} className="focus:outline-none">
        {alert ? (
          <FormAlert variant={alert.variant} className="mb-4">
            {alert.text}
          </FormAlert>
        ) : null}
      </div>
    ),
  };
}
