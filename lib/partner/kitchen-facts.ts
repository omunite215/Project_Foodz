import { z } from 'zod';
import type { PartnerKitchen } from '@/server/modules/partners/schema';

/*
 * How fresh the kitchen's facts are on the partner Home (U36, P117.1, P117.2). The page's copy is
 * as fresh as its render; while the idle screen or the offline home is in front, the same read
 * (`GET /api/v1/partner/me`) runs every 60 seconds, and at once when the app comes back to the
 * front or the connection comes back. While he holds an order (an offer open, or a delivery)
 * nothing extra is read: the delivery's own 5-second read runs. With no connection the last
 * facts stay. No partner event and no push.
 */

export const KITCHEN_READ_MS = 60_000;
/** Signals of one return (the browser's `online`, a send getting through) make one read. */
const AT_ONCE_GAP_MS = 5_000;
const READ_TIMEOUT_MS = 8_000;

const kitchenSchema: z.ZodType<PartnerKitchen> = z.object({
  isOpen: z.boolean(),
  offlineLine: z.string(),
  onlineLine: z.string(),
  point: z.object({ lat: z.number(), lng: z.number() }),
  radiusKm: z.number(),
  timeZone: z.string(),
});

const homeAnswer = z.object({ screen: z.literal('home'), kitchen: kitchenSchema });

/** The kitchen's facts from the partner's state, or null for any other answer. */
export function kitchenFrom(body: unknown): PartnerKitchen | null {
  const parsed = homeAnswer.safeParse(body);
  return parsed.success ? parsed.data.kitchen : null;
}

export const sameKitchen = (a: PartnerKitchen, b: PartnerKitchen): boolean =>
  a.isOpen === b.isOpen &&
  a.offlineLine === b.offlineLine &&
  a.onlineLine === b.onlineLine &&
  a.point.lat === b.point.lat &&
  a.point.lng === b.point.lng &&
  a.radiusKm === b.radiusKm &&
  a.timeZone === b.timeZone;

/** The partner's own read, as the page makes it. Null when it couldn't be read. */
export async function readKitchenFacts(): Promise<PartnerKitchen | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    const response = await fetch('/api/v1/partner/me', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return kitchenFrom(await response.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface KitchenWatch {
  /** Whether the idle screen or the offline home is in front: not while holding an order. */
  setFront(front: boolean): void;
  /** The page was just read (its render): the minute counts from now. */
  fresh(): void;
  /** The connection came back without the browser saying so (a send got through). */
  reconnected(): void;
  stop(): void;
}

/** Runs `read` on U36's schedule. The page's render counts as the first read. */
export function watchKitchen(read: () => Promise<unknown>): KitchenWatch {
  let front = false;
  let stopped = false;
  let readAt = Date.now();
  let reading = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const inFront = () => !stopped && front && document.visibilityState === 'visible';

  function clear() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function readNow() {
    // With no network the last facts stay; the browser's `online` reads them.
    if (!inFront() || reading || !navigator.onLine) return;
    readAt = Date.now();
    reading = true;
    void read()
      .catch(() => null)
      .finally(() => {
        reading = false;
      });
  }

  function schedule(delay = Math.max(0, readAt + KITCHEN_READ_MS - Date.now())) {
    clear();
    if (!inFront()) return;
    timer = setTimeout(() => {
      timer = null;
      readNow();
      // A minute after this one, read or not (offline), so a dead zone never spins.
      schedule(KITCHEN_READ_MS);
    }, delay);
  }

  function atOnce() {
    if (Date.now() - readAt >= AT_ONCE_GAP_MS) readNow();
    schedule();
  }

  const onVisibility = () => (document.visibilityState === 'visible' ? atOnce() : clear());
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', atOnce);

  return {
    setFront(next) {
      if (stopped || next === front) return;
      front = next;
      schedule();
    },
    fresh() {
      readAt = Date.now();
      schedule();
    },
    reconnected: atOnce,
    stop() {
      stopped = true;
      clear();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', atOnce);
    },
  };
}
