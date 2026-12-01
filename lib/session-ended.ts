'use client';

import { useSyncExternalStore } from 'react';

/*
 * F11 Y3: this tab's session ended under it (a ban, a role change or staff's "Sign out of all
 * devices"): `session.ended` arrived on the person's own channel, or a request from a page that
 * had a session answered 401. The event carries no reason, so neither does anything drawn from
 * this flag. Once set it stays set until the next full page load.
 */

let ended = false;
let startedAt: number | null = null;
const listeners = new Set<() => void>();

/** When this tab's session began (the server's time), so older `session.ended` events are ignored. */
export function setSessionStart(iso: string | null): void {
  startedAt = iso ? Date.parse(iso) : null;
}

/**
 * The session ended. `at` is the event's time: an event about sessions that ended before this
 * one began (a job repeating the cut after an undo) changes nothing.
 */
export function markSessionEnded(at?: string): void {
  if (ended) return;
  if (at && startedAt !== null && Date.parse(at) < startedAt) return;
  ended = true;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Outside React: has this tab's session ended? (Refreshes must not run after it.) */
export const isSessionEnded = () => ended;

export function useSessionEnded(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => ended,
    () => false,
  );
}

/** For tests: hear the flag change. */
export const subscribeForTests = (listener: () => void) => subscribe(listener);

/** For tests and stories only. */
export function resetSessionEndedForTests(): void {
  ended = false;
  for (const listener of listeners) listener();
}
