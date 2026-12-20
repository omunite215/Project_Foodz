'use client';

import { RATING_COPY } from '@/lib/rating-text';

/**
 * "Share my review publicly" (F14 S10, F19 1.4): a native checkbox with `role="switch"`, off by
 * default, its whole row a 44 px target, and the line under it saying what becomes public.
 */
export function ShareSwitch({
  id,
  about,
  checked,
  hint,
  disabled = false,
  className,
  onChange,
}: {
  id: string;
  /** The dish, for screen readers, when a card has more than one switch. */
  about: string;
  checked: boolean;
  hint: string;
  disabled?: boolean;
  className?: string;
  onChange: (on: boolean) => void;
}) {
  const hintId = `${id}-hint`;
  return (
    <div className={className}>
      <label className="inline-flex min-h-11 cursor-pointer items-center gap-3 has-disabled:cursor-not-allowed">
        <input
          id={id}
          type="checkbox"
          role="switch"
          aria-checked={checked}
          aria-describedby={hintId}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.checked)}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className="flex h-6 w-11 shrink-0 items-center rounded-full bg-neutral-5 p-0.5 transition-colors peer-checked:bg-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-focus-visible:outline-solid peer-disabled:opacity-50 motion-reduce:transition-none [&>span]:transition-transform peer-checked:[&>span]:translate-x-5 motion-reduce:[&>span]:transition-none"
        >
          <span className="size-5 rounded-full bg-white shadow-sm" />
        </span>
        <span className="text-body-4 font-medium text-neutral-1">
          {RATING_COPY.shareLabel}
          <span className="sr-only"> ({about})</span>
        </span>
      </label>
      <p id={hintId} className="text-body-5 text-neutral-3">
        {hint}
      </p>
    </div>
  );
}
