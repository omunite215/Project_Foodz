'use client';

import { useEffect, useState } from 'react';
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

/** Whether an Undo's server deadline is still ahead. */
export const undoOpen = (until: string | null | undefined) =>
  Boolean(until) && toLocalMs(until ?? '') > Date.now();

/**
 * True while `until` is ahead; flips to false at the deadline (one timer), so an inline Undo goes
 * when its notice does.
 */
export function useUndoOpen(until: string | null | undefined): boolean {
  const [, setTick] = useState(0);
  const open = undoOpen(until);
  useEffect(() => {
    if (!until) return undefined;
    const wait = toLocalMs(until) - Date.now();
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => setTick((tick) => tick + 1), wait + 20);
    return () => clearTimeout(timer);
  }, [until]);
  return open;
}
