'use client';

import {
  createContext,
  createElement,
  type ReactNode,
  use,
  useEffect,
  useSyncExternalStore,
} from 'react';

/*
 * Countdowns on the server's clock (F12 design 8.4, S2.5, S2.6): "now" is the `serverNow` the
 * page was rendered with, plus the time since this page's script started, so a phone that runs 7
 * minutes fast, or sits in Tokyo, reads the same as the server. One shared timer wakes on each
 * whole minute of that time and at each offer's known end; it recomputes at once when the tab
 * comes back or the page is restored from the back-forward cache. Never a live region.
 */

const MINUTE_MS = 60_000;

/** How far the server's clock is ahead of this device's, from one page's `serverNow`. */
export const offsetFrom = (serverNowIso: string, deviceNowMs: number) => {
  const server = Date.parse(serverNowIso);
  return Number.isFinite(server) ? server - deviceNowMs : 0;
};

/**
 * Milliseconds until the clock next needs to wake: the next whole minute of server time, or an
 * offer's end before it. Never less than 50 ms, so an end that is "now" doesn't spin.
 */
export function nextWakeIn(nowMs: number, ends: Iterable<number>): number {
  let next = (Math.floor(nowMs / MINUTE_MS) + 1) * MINUTE_MS;
  for (const end of ends) {
    if (end > nowMs && end < next) next = end;
  }
  return Math.max(50, next - nowMs);
}

// ------------------------------------------------------------------ the shared store

let offset: number | null = null;
let current = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const ends = new Map<number, number>();

const serverTime = () => Date.now() + (offset ?? 0);

function emit() {
  current = serverTime();
  for (const listener of listeners) listener();
}

function schedule() {
  clearTimeout(timer);
  if (listeners.size === 0) return;
  timer = setTimeout(
    () => {
      emit();
      schedule();
    },
    nextWakeIn(serverTime(), ends.keys()),
  );
}

function wake() {
  if (document.visibilityState === 'hidden') return;
  emit();
  schedule();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
  }
  listeners.add(listener);
  schedule();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
    }
  };
}

/** Each page's `serverNow` refreshes the offset (design 8.4). */
export function syncServerClock(serverNowIso: string) {
  offset = offsetFrom(serverNowIso, Date.now());
  emit();
  schedule();
}

function watchEnd(end: number) {
  ends.set(end, (ends.get(end) ?? 0) + 1);
  schedule();
  return () => {
    const count = (ends.get(end) ?? 1) - 1;
    if (count <= 0) ends.delete(end);
    else ends.set(end, count);
  };
}

// ------------------------------------------------------------------ React

interface ClockSource {
  /** The server's clock when this page was rendered. */
  serverNow: string | null;
  /** The store's zone, for the ended words ("ended at 9:00 pm"). */
  timeZone?: string;
  /** A fixed moment (the builder's preview "Show as at"): the clock never moves. */
  fixedNow?: number;
}

const ServerClockContext = createContext<ClockSource>({ serverNow: null });

/** The storefront's pages (and the builder's preview) give their parts the server's time. */
export function ServerClockProvider({
  serverNow,
  timeZone,
  fixedNow,
  children,
}: ClockSource & { children: ReactNode }) {
  useEffect(() => {
    if (serverNow && fixedNow === undefined) syncServerClock(serverNow);
  }, [serverNow, fixedNow]);
  return createElement(
    ServerClockContext,
    {
      value: {
        serverNow,
        ...(timeZone ? { timeZone } : {}),
        ...(fixedNow === undefined ? {} : { fixedNow }),
      },
    },
    children,
  );
}

/** The store's zone for customer time words; Boston when no page gave one. */
export const useStoreZone = () => use(ServerClockContext).timeZone ?? 'America/New_York';

const noSubscribe = () => () => {};
/** Without a server time (stories, tests): this device's, to the minute, so snapshots are stable. */
const deviceMinute = () => Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;

/** The clock's value now; the first page's `serverNow` sets the offset before anything ticks. */
function snapshot(pageNow: string | null): number {
  if (offset === null) {
    if (!pageNow) return deviceMinute();
    offset = offsetFrom(pageNow, Date.now());
    current = serverTime();
  }
  return current || serverTime();
}

/**
 * The server's time now, updated on the whole minute and at `endsAt` (when given), so an offer
 * ends in place within a second of its end. The server's HTML and hydration use the page's own
 * `serverNow`, so the first paint and the server agree.
 */
export function useServerClock(endsAt?: string | null): number {
  const source = use(ServerClockContext);
  const fixed = source.fixedNow;
  const pageNow = source.serverNow;
  const initial = pageNow ? Date.parse(pageNow) : 0;
  const end = endsAt ? Date.parse(endsAt) : Number.NaN;
  useEffect(() => {
    if (fixed !== undefined || !Number.isFinite(end)) return undefined;
    return watchEnd(end);
  }, [end, fixed]);
  const live = useSyncExternalStore(
    fixed === undefined ? subscribe : noSubscribe,
    () => snapshot(pageNow),
    () => initial || deviceMinute(),
  );
  return fixed ?? live;
}
