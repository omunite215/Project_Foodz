'use client';

import { CirclePause, CirclePlay } from 'lucide-react';
import { useState } from 'react';
import { pauseOrdersAction, resumeOrdersAction } from '@/server/modules/store-settings/actions';
import type { OrdersNow, StoreSettingsPage } from '@/server/modules/store-settings/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { cn } from '@/lib/utils';

/*
 * "Orders right now" (F18 design 7, A281): whether the kitchen takes orders, and for a real
 * admin, pausing new orders for 15, 30 or 60 minutes or until closing, and resuming early. A
 * pause ends by itself; checkout refuses while it holds.
 */

export type PauseChoice = { minutes: 15 | 30 | 60 } | { untilClosing: true };

/** What a pause or resume answered: its words, and the pause's end when it paused. */
export type PauseChange = { words: string; until: string | null };

export function usePauseControls(onChanged: (change: PauseChange) => void) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = async (
    task: () => Promise<{ ok: true; change: PauseChange } | { ok: false; message: string }>,
  ) => {
    setPending(true);
    setFailure(null);
    const result = await task();
    setPending(false);
    if (result.ok) {
      announce(result.change.words);
      onChanged(result.change);
    } else setFailure(result.message);
  };
  const pause = (choice: PauseChoice) =>
    run(async () => {
      const outcome = await callAction(() =>
        pauseOrdersAction({ ...choice, key: crypto.randomUUID() }),
      );
      return outcome.ok
        ? { ok: true, change: { words: outcome.data.words, until: outcome.data.until } }
        : { ok: false, message: outcome.error.message };
    });
  const resume = () =>
    run(async () => {
      const outcome = await callAction(() => resumeOrdersAction({ key: crypto.randomUUID() }));
      return outcome.ok
        ? { ok: true, change: { words: outcome.data.words, until: null } }
        : { ok: false, message: outcome.error.message };
    });
  return { pending, failure, pause, resume };
}

export function PauseChoices({
  options,
  untilClosingWords,
  disabled,
  onPause,
}: {
  options: StoreSettingsPage['pauseOptions'];
  untilClosingWords: string | null;
  disabled: boolean;
  onPause: (choice: PauseChoice) => void;
}) {
  return (
    <ul className="flex flex-wrap gap-2">
      {options.map((minutes) => (
        <li key={minutes}>
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white tabular-nums"
            disabled={disabled}
            onClick={() => onPause({ minutes })}
          >
            {minutes === 60 ? '1 hour' : `${minutes} minutes`}
          </Button>
        </li>
      ))}
      {untilClosingWords ? (
        <li>
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            disabled={disabled}
            onClick={() => onPause({ untilClosing: true })}
          >
            Until closing ({untilClosingWords})
          </Button>
        </li>
      ) : null}
    </ul>
  );
}

export function OrdersNowCard({
  ordersNow,
  canPause,
  pauseOptions,
  untilClosingWords,
  onChanged,
}: {
  ordersNow: OrdersNow;
  canPause: boolean;
  pauseOptions: StoreSettingsPage['pauseOptions'];
  untilClosingWords: string | null;
  onChanged: (change: PauseChange) => void;
}) {
  const controls = usePauseControls(onChanged);
  const paused = ordersNow.state === 'paused';
  return (
    <section
      aria-labelledby="orders-now-title"
      className={cn(
        'rounded-2xl border bg-white p-5',
        paused ? 'border-tag-6-bg' : 'border-neutral-6',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {paused ? (
            <CirclePause className="mt-0.5 size-5 shrink-0 text-neutral-1" aria-hidden />
          ) : (
            <CirclePlay className="mt-0.5 size-5 shrink-0 text-neutral-3" aria-hidden />
          )}
          <div>
            <h2 id="orders-now-title" className="text-body-3 font-semibold text-neutral-1">
              Orders right now
            </h2>
            <p className="mt-0.5 text-body-4 text-neutral-2">{ordersNow.words}</p>
          </div>
        </div>
        {paused && canPause ? (
          <Button
            type="button"
            size="touch"
            disabled={controls.pending}
            onClick={() => void controls.resume()}
          >
            Resume new orders
          </Button>
        ) : null}
      </div>
      {ordersNow.state === 'open' && canPause ? (
        <div className="mt-4">
          <p className="text-body-5 font-medium text-neutral-2">Pause new orders for</p>
          <div className="mt-2">
            <PauseChoices
              options={pauseOptions}
              untilClosingWords={untilClosingWords}
              disabled={controls.pending}
              onPause={(choice) => void controls.pause(choice)}
            />
          </div>
          <p className="mt-2 text-body-5 text-neutral-3">
            Orders already placed carry on. Customers see that you&apos;ve paused, and checkout
            waits until the pause ends.
          </p>
        </div>
      ) : null}
      {controls.failure ? (
        <FormAlert variant="error" className="mt-4">
          {controls.failure}
        </FormAlert>
      ) : null}
    </section>
  );
}
