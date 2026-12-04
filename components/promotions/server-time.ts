'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { createUndoDeadlines } from '@/lib/admin/undo-state';
import { offsetFrom } from '@/lib/server-clock';

/*
 * The staff screens' reading of the server's clock (F12 design 0, A103.6): every page and list
 * carries `serverNow`, and an Undo's 10 s count from the server's `undoUntil`, never from this
 * laptop's clock (which may be in London or 7 minutes fast).
 */

let offset = 0;

/** Each answer with `serverNow` refreshes how far the server is ahead of this device. */
export function noteServerNow(serverNow: string) {
  offset = offsetFrom(serverNow, Date.now());
}

/** A server instant as this device's milliseconds. */
export const toLocalMs = (iso: string) => Date.parse(iso) - offset;

// One deadline per Undo, fixed when it is first read, for the strip, the row and the notice.
const deadlines = createUndoDeadlines(toLocalMs);

/** An Undo's server deadline as this device's milliseconds, the same for every reader. */
export const undoDeadline = (until: string) => deadlines.localMs(until);

/**
 * Fixes an Undo's deadline from the action's answer: its time left (`until − at`, both the
 * database's clock) counted from `sentAt`, when this device sent the action (lib/admin/undo-state).
 */
export const undoDeadlineFrom = (undo: { until: string; at?: string | null }, sentAt: number) =>
  deadlines.fromAnswer(undo, sentAt);

/** Whether an Undo's server deadline is still ahead. */
export const undoOpen = (until: string | null | undefined) => deadlines.open(until, Date.now());

/**
 * True while `until` is ahead; flips to false at the deadline (one timer), so an inline Undo goes
 * when its notice does. The answer is read from the clock on every render, never kept: a value
 * kept from the render that showed the Undo would hold it open past its deadline.
 */
export function useUndoOpen(until: string | null | undefined): boolean {
  const subscribe = useCallback(
    (changed: () => void) => {
      if (!until) return () => undefined;
      const timer = setTimeout(changed, Math.max(0, undoDeadline(until) - Date.now()) + 20);
      return () => clearTimeout(timer);
    },
    [until],
  );
  const read = () => undoOpen(until);
  return useSyncExternalStore(subscribe, read, read);
}
