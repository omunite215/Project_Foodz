'use client';

import { CirclePause } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { BoardPauseState } from '@/server/modules/board/schema';
import { Banner, BannerAction } from '@/components/admin/banners';
import { FormAlert } from '@/components/forms/form-alert';
import {
  type PauseChange,
  PauseChoices,
  usePauseControls,
} from '@/components/store-settings/orders-now-card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/*
 * "Pause new orders" on the board (F18 design 7, A281): beside "Sold out" for a real ADMIN, a
 * dialog with 15, 30 or 60 minutes or until closing; while paused, a banner with Resume. The
 * kitchen and support see the banner only. A pause ends by itself; checkout refuses while it
 * holds.
 */

/** The board's pause, with this tab's own change shown until the next snapshot. */
export function useBoardPause(fromServer: BoardPauseState | undefined, asOf: string) {
  const router = useRouter();
  const [local, setLocal] = useState<{ asOf: string; pause: BoardPauseState } | null>(null);
  const pause = local && local.asOf === asOf ? local.pause : fromServer;

  // The pause ends by itself: read the board again when it does.
  const until = pause?.state === 'paused' ? pause.pausedUntil : null;
  useEffect(() => {
    const wait = until ? Date.parse(until) - Date.now() : Number.POSITIVE_INFINITY;
    if (wait > 2 ** 31 - 1) return () => undefined;
    const timer = setTimeout(() => router.refresh(), Math.max(0, wait) + 1_000);
    return () => clearTimeout(timer);
  }, [until, router]);

  const changed = (change: PauseChange) => {
    if (!pause) return;
    setLocal({
      asOf,
      pause: change.until
        ? { ...pause, state: 'paused', words: change.words, pausedUntil: change.until }
        : { ...pause, state: 'open', words: change.words, pausedUntil: null },
    });
    router.refresh();
  };
  return { pause, changed };
}

export function PauseButton({
  pause,
  onChanged,
}: {
  pause: BoardPauseState;
  onChanged: (change: PauseChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const controls = usePauseControls((change) => {
    setOpen(false);
    onChanged(change);
  });
  if (!pause.canPause || pause.state !== 'open') return null;
  return (
    <>
      <Button type="button" variant="outline" size="kitchen" onClick={() => setOpen(true)}>
        <CirclePause className="size-5" aria-hidden />
        Pause new orders
      </Button>
      <Dialog open={open} onOpenChange={(next) => (controls.pending ? undefined : setOpen(next))}>
        <DialogContent className="bg-white p-5 sm:max-w-md" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle className="font-heading text-title-2 text-neutral-1">
              Pause new orders?
            </DialogTitle>
            <DialogDescription className="text-body-4 text-neutral-2">
              Orders already placed carry on. Customers can&apos;t check out until the pause ends,
              and nothing is charged.
            </DialogDescription>
          </DialogHeader>
          <PauseChoices
            options={pause.pauseOptions}
            untilClosingWords={pause.untilClosingWords}
            disabled={controls.pending}
            onPause={(choice) => void controls.pause(choice)}
          />
          {controls.failure ? <FormAlert variant="error">{controls.failure}</FormAlert> : null}
          <DialogFooter className="-mx-5 -mb-5 bg-neutral-8 px-5">
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              disabled={controls.pending}
              onClick={() => setOpen(false)}
            >
              Keep taking orders
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function PausedBanner({
  pause,
  onChanged,
}: {
  pause: BoardPauseState;
  onChanged: (change: PauseChange) => void;
}) {
  const controls = usePauseControls(onChanged);
  if (pause.state !== 'paused') return null;
  return (
    <Banner
      variant="warning"
      icon={CirclePause}
      data-banner="paused"
      action={
        pause.canPause ? (
          <BannerAction onClick={() => void controls.resume()}>
            {controls.pending ? 'Resuming…' : 'Resume new orders'}
          </BannerAction>
        ) : undefined
      }
    >
      {pause.words}
      {controls.failure ? ` ${controls.failure}` : ''}
    </Banner>
  );
}
