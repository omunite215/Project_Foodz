'use client';

import { useSyncExternalStore } from 'react';

/*
 * F11 Y3: this tab's session ended under it (a ban, a role change or staff's "Sign out of all
 * devices"): `session.ended` arrived on the person's own channel, or a request from a page that
 * had a session answered 401. The event carries no reason, so neither does anything drawn from
 * this flag. Once set it stays set until the next full page load.
 */

let ended = false;
const listeners = new Set<() => void>();

export function markSessionEnded(): void {
  if (ended) return;
  ended = true;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useSessionEnded(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => ended,
    () => false,
  );
}

/** For tests and stories only. */
export function resetSessionEndedForTests(): void {
  ended = false;
  for (const listener of listeners) listener();
}
