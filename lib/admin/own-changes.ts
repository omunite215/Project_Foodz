/*
 * This screen's own changes, so the realtime echo of one doesn't read everything again (staff
 * acceptance M1). A change is applied from its answer and read once after it; the event the
 * server sends for it, before or just after that answer, is the same change. Anyone else's
 * change, and any later one, still reads at once.
 */

/** How long after the answer its echo is still expected. */
export const ECHO_MS = 10_000;
const KEPT_DECISIONS = 200;

interface Expected {
  /** Changes sent and not answered yet. */
  inFlight: number;
  /** Echoes still to come: one per change the server took. */
  echoes: number;
  /** Until when an answered change's echo is waited for. */
  until: number;
}

const expected = new Map<string, Expected>();
// One decision per event, so every screen listening reads it the same way.
const decided = new Map<string, boolean>();

const live = (entry: Expected | undefined, now: number) =>
  entry !== undefined && (entry.inFlight > 0 || now <= entry.until) ? entry : undefined;

/** Just before a change to campaign or coupon `id` is sent. */
export function ownChangeSent(id: string, now = Date.now()) {
  const entry = live(expected.get(id), now);
  expected.set(id, {
    inFlight: (entry?.inFlight ?? 0) + 1,
    echoes: (entry?.echoes ?? 0) + 1,
    until: entry?.until ?? now,
  });
}

/** Its answer came: `changed` when the server took it (a refusal sends no event). */
export function ownChangeAnswered(id: string, changed: boolean, now = Date.now()) {
  const entry = expected.get(id);
  if (!entry) return;
  expected.set(id, {
    inFlight: Math.max(0, entry.inFlight - 1),
    echoes: Math.max(0, entry.echoes - (changed ? 0 : 1)),
    until: now + ECHO_MS,
  });
}

/**
 * True when this event is the echo of a change of this screen's own: one sent and not answered
 * yet, or answered in the last 10 s. Each change takes one echo; the decision is kept per event.
 */
export function isOwnEcho(event: { id: string; kind: string; at: string }, now = Date.now()) {
  const key = `${event.id}|${event.kind}|${event.at}`;
  const known = decided.get(key);
  if (known !== undefined) return known;
  const entry = live(expected.get(event.id), now);
  const echo = entry !== undefined && entry.echoes > 0;
  if (entry && echo) entry.echoes -= 1;
  if (entry && entry.echoes === 0 && entry.inFlight === 0) expected.delete(event.id);
  decided.set(key, echo);
  if (decided.size > KEPT_DECISIONS) {
    const oldest = decided.keys().next();
    if (!oldest.done) decided.delete(oldest.value);
  }
  return echo;
}

/** Forgets everything (tests). */
export function resetOwnChanges() {
  expected.clear();
  decided.clear();
}
