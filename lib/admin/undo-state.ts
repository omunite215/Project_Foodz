/*
 * The 10-second Undo's rules (F12 design 3.1), kept pure so the strip, the row's Undo and the
 * notice follow the same ones. An Undo counts from the server's `undoUntil`; once pressed it
 * waits for its answer whatever the clock says, and "The time to undo is over." is said only for
 * an Undo nobody pressed.
 */

export interface UndoRef {
  eventId: string;
  until: string;
}

const KEPT = 100;

/**
 * Each Undo's deadline on this device, fixed the first time anything reads it. The strip, the
 * row's Undo and the notice then go at the same moment, even when a later answer that arrived
 * slowly moves the reading of the server's clock.
 */
export function createUndoDeadlines(toLocalMs: (iso: string) => number) {
  const fixed = new Map<string, number>();
  const keep = (until: string, at: number): number => {
    fixed.set(until, at);
    if (fixed.size > KEPT) {
      const oldest = fixed.keys().next().value;
      if (oldest !== undefined) fixed.delete(oldest);
    }
    return at;
  };
  const localMs = (until: string): number => fixed.get(until) ?? keep(until, toLocalMs(until));
  return {
    localMs,
    /**
     * Fixes the deadline of an Undo an action's answer brought: the database set `until` by its
     * own clock and read that clock (`at`) in the same statement, so the time left is
     * `until − at`, counted from `sentAt` on this device. No reading of another clock comes into
     * it, and the deadline is never later than the database's own, which checks it.
     */
    fromAnswer: (undo: { until: string; at?: string | null }, sentAt: number): number => {
      const known = fixed.get(undo.until);
      if (known !== undefined) return known;
      const left = undo.at ? Date.parse(undo.until) - Date.parse(undo.at) : Number.NaN;
      return Number.isFinite(left)
        ? keep(undo.until, sentAt + Math.max(0, left))
        : localMs(undo.until);
    },
    /** Whether `until` is still ahead of `nowMs`. */
    open: (until: string | null | undefined, nowMs: number) =>
      Boolean(until) && localMs(until ?? '') > nowMs,
    size: () => fixed.size,
  };
}

/** How the last press of an Undo was answered. */
export interface UndoDone {
  eventId: string;
  refused: boolean;
}

/** Whether an Undo is on screen: open, or pressed and waiting for its answer, and not answered. */
export function undoShown({
  undo,
  open,
  pressed,
  done,
}: {
  undo: UndoRef | null;
  open: boolean;
  pressed: boolean;
  done: UndoDone | null;
}): boolean {
  if (!undo || done?.eventId === undo.eventId) return false;
  return open || pressed;
}

/**
 * What an Undo that just left the screen means for focus and words:
 * - `timed-out`: nobody pressed it and its time ran out. Focus goes to the control in its place
 *   and "The time to undo is over." is said once.
 * - `refused`: the server refused it. Focus goes to the control in its place; the refusal's
 *   notice says why.
 * - `undone`: it went through, or the screen moved on. The screen places focus itself.
 */
export function undoLeft({
  undo,
  open,
  done,
}: {
  undo: UndoRef | null;
  open: boolean;
  done: UndoDone | null;
}): 'timed-out' | 'refused' | 'undone' {
  if (!undo) return 'undone';
  if (done?.eventId === undo.eventId) return done.refused ? 'refused' : 'undone';
  return open ? 'undone' : 'timed-out';
}
