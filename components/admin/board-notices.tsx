'use client';

import { X } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { scrollToClear } from '@/lib/admin/notice-clearance';
import { announce } from '@/lib/announce';
import { useMotion } from '@/lib/motion';

/*
 * Short-lived board notices (F5 design 1.6): a cancelled card (A3.7), a refused move (A4.6), a
 * device that won't keep the screen on. Each stays 8 seconds, longer while hovered or focused;
 * at most three, the oldest leaving first. Their words are announced once and they never take
 * focus; Escape dismisses the focused one.
 */

export interface BoardNotice {
  id: number;
  text: string;
  variant: 'info' | 'error' | 'warning';
  /** F11 3.2.4: "Mila Novak is banned." with "Undo". */
  action?: {
    label: string;
    onSelect: () => void;
    /** "Undo pausing Korean BBQ weekend" */ name?: string;
  };
  /** F12 3.2: "Switch it off in Coupons", after the text. */
  link?: { href: Route; words: string };
  /**
   * F12 3.1: the Undo's deadline (this device's ms, from the server's `undoUntil`). The notice
   * stays until then, longer while hovered or focused, but its action goes at the deadline.
   */
  until?: number;
}

export const NOTICE_MS = 8_000;
const MAX_NOTICES = 3;

let notices: BoardNotice[] = [];
let nextId = 1;
// Extra room at the page's end while notices show, so a row near it can scroll clear of them.
let room = 0;
const listeners = new Set<() => void>();
const emit = () => {
  if (notices.length === 0) room = 0;
  for (const listener of listeners) listener();
};

// Under the sticky top bar (h-14) with a little air.
const TOP_INSET_PX = 64;

/**
 * F12 design 3.1: after a row's action, its inline Undo sits right after the control that acted,
 * so the notice it raised must not cover the row. Once the notice is drawn, the page scrolls the
 * row up above the stack (at once under reduced motion), adding room at its end when it can't
 * scroll that far. Focus stays where it is.
 */
export function keepClearOfNotices(target: Element | null): void {
  if (!target) return;
  requestAnimationFrame(() => {
    const stack = document.querySelector('[data-board-notices]');
    if (!stack || !target.isConnected) return;
    const by = scrollToClear(target.getBoundingClientRect(), stack.getBoundingClientRect(), {
      topInset: TOP_INSET_PX,
    });
    if (by <= 0) return;
    const scroller = document.scrollingElement ?? document.documentElement;
    const left = scroller.scrollHeight - window.innerHeight - window.scrollY;
    if (left < by) {
      room = Math.ceil(by - left);
      emit();
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() =>
      window.scrollBy({ top: by, behavior: reduced ? 'instant' : 'smooth' }),
    );
  });
}

export function showBoardNotice(
  text: string,
  {
    variant = 'info',
    assertive = false,
    action,
    link,
    until,
  }: {
    variant?: BoardNotice['variant'];
    assertive?: boolean;
    action?: BoardNotice['action'];
    link?: BoardNotice['link'];
    until?: number;
  } = {},
): number {
  const id = nextId++;
  notices = [
    ...notices,
    {
      id,
      text,
      variant,
      ...(action ? { action } : {}),
      ...(link ? { link } : {}),
      ...(until ? { until } : {}),
    },
  ].slice(-MAX_NOTICES);
  emit();
  announce(text, { assertive });
  return id;
}

export function dismissBoardNotice(id: number): void {
  notices = notices.filter((notice) => notice.id !== id);
  emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const EMPTY: BoardNotice[] = [];

function Notice({ notice }: { notice: BoardNotice }) {
  const ref = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  const [expired, setExpired] = useState(false);

  // The Undo goes at its deadline whatever happens (the server refuses after it).
  useEffect(() => {
    if (!notice.until) return undefined;
    const timer = setTimeout(() => setExpired(true), Math.max(0, notice.until - Date.now()));
    return () => clearTimeout(timer);
  }, [notice.until]);

  // Held while hovered or focused (design 1.6): the timer waits.
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const hold = () => setHeld(true);
    const release = (event: Event) => {
      const next = event instanceof FocusEvent ? event.relatedTarget : null;
      if (next instanceof Node && element.contains(next)) return;
      setHeld(false);
    };
    element.addEventListener('pointerenter', hold);
    element.addEventListener('pointerleave', release);
    element.addEventListener('focusin', hold);
    element.addEventListener('focusout', release);
    return () => {
      element.removeEventListener('pointerenter', hold);
      element.removeEventListener('pointerleave', release);
      element.removeEventListener('focusin', hold);
      element.removeEventListener('focusout', release);
    };
  }, []);

  useEffect(() => {
    if (held) return undefined;
    // With an Undo it stays until the deadline; otherwise 8 s.
    const wait = notice.until && !expired ? Math.max(0, notice.until - Date.now()) : NOTICE_MS;
    const timer = setTimeout(() => dismissBoardNotice(notice.id), expired ? 0 : wait);
    return () => clearTimeout(timer);
  }, [held, expired, notice.id, notice.until]);

  useMotion(
    (motion) => {
      if (!ref.current) return;
      motion.from(ref.current, {
        y: 8,
        opacity: 0,
        duration: motion.reduced ? 0.12 : 0.2,
        ease: 'power2.out',
      });
      // The undo bar shrinks over the time left (decoration; none under reduced motion).
      if (barRef.current && notice.until && !motion.reduced) {
        motion.fromTo(
          barRef.current,
          { scaleX: 1 },
          {
            scaleX: 0,
            duration: Math.max(0, notice.until - Date.now()) / 1000,
            ease: 'none',
            transformOrigin: 'left center',
          },
        );
      }
    },
    { scope: ref },
  );
  const action = notice.action && !(notice.until && expired) ? notice.action : null;

  return (
    <div ref={ref} className="relative">
      <FormAlert
        variant={notice.variant}
        className="pr-14 shadow-raised"
        action={
          action ? (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              aria-label={action.name}
              onClick={() => {
                dismissBoardNotice(notice.id);
                action.onSelect();
              }}
            >
              {action.label}
            </Button>
          ) : undefined
        }
      >
        {notice.text}
        {notice.link ? (
          <>
            {' '}
            <Link
              href={notice.link.href}
              className="-my-3 inline-block py-3 font-medium underline underline-offset-4"
            >
              {notice.link.words}
            </Link>
          </>
        ) : null}
      </FormAlert>
      {notice.until && !expired ? (
        <div
          aria-hidden
          className="absolute inset-x-3 bottom-0 h-0.5 overflow-hidden rounded-full motion-reduce:hidden"
        >
          <div ref={barRef} className="h-full w-full bg-brand-strong" />
        </div>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-touch"
        aria-label="Dismiss"
        onClick={() => dismissBoardNotice(notice.id)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') dismissBoardNotice(notice.id);
        }}
        className="absolute top-1.5 right-1.5 text-neutral-1 hover:bg-white/60"
      >
        <X className="size-5" aria-hidden />
      </Button>
    </div>
  );
}

export function BoardNotices() {
  const current = useSyncExternalStore(
    subscribe,
    () => notices,
    () => EMPTY,
  );
  const extra = useSyncExternalStore(
    subscribe,
    () => room,
    () => 0,
  );
  if (current.length === 0) return null;
  return (
    <>
      {extra > 0 ? <div aria-hidden className="shrink-0" style={{ height: extra }} /> : null}
      <div
        data-board-notices
        className="fixed inset-x-4 bottom-4 z-40 flex flex-col gap-2 md:right-6 md:bottom-6 md:left-auto md:w-[400px]"
      >
        {current.map((notice) => (
          <Notice key={notice.id} notice={notice} />
        ))}
      </div>
    </>
  );
}
