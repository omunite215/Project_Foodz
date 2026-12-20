// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PartnerKitchen } from '@/server/modules/partners/schema';
import {
  KITCHEN_READ_MS,
  type KitchenWatch,
  kitchenFrom,
  readKitchenFacts,
  sameKitchen,
  watchKitchen,
} from './kitchen-facts';

/*
 * How fresh the kitchen's facts are on the partner Home (U36, P117.1, P117.2): every 60 s while
 * the idle screen or the offline home is in front, at once on coming back to the app or getting
 * the connection back, and nothing extra while he holds an order. Timers and the clock are fake.
 */

const phone = { visibility: 'visible' as DocumentVisibilityState, online: true };

function setVisibility(visibility: DocumentVisibilityState) {
  phone.visibility = visibility;
  document.dispatchEvent(new Event('visibilitychange'));
}

function setConnection(online: boolean) {
  phone.online = online;
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}

beforeAll(() => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => phone.visibility,
  });
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => phone.online });
});

let watch: KitchenWatch | null = null;
let reads = 0;
const read = async () => {
  reads += 1;
};

/** A Home that has just rendered with the page's own facts. */
function openHome({ front = true } = {}) {
  watch = watchKitchen(read);
  watch.setFront(front);
  return watch;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-04T15:45:00Z'));
  phone.visibility = 'visible';
  phone.online = true;
  reads = 0;
});

afterEach(() => {
  watch?.stop();
  watch = null;
  vi.useRealTimers();
});

describe('the minute read on the idle screen and the offline home (P117.1)', () => {
  it('reads the facts again every 60 seconds, counted from the page render', async () => {
    openHome();
    await vi.advanceTimersByTimeAsync(KITCHEN_READ_MS - 1);
    expect(reads).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(KITCHEN_READ_MS);
    expect(reads).toBe(2);
    // 10:45 am to noon: Luis's screen has been read 75 times, never only at the page load.
    await vi.advanceTimersByTimeAsync(73 * KITCHEN_READ_MS);
    expect(reads).toBe(75);
  });

  it('counts the minute again from a fresh page render', async () => {
    const home = openHome();
    await vi.advanceTimersByTimeAsync(50_000);
    home.fresh();
    await vi.advanceTimersByTimeAsync(KITCHEN_READ_MS - 1);
    expect(reads).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toBe(1);
  });

  it('reads nothing while the app is in the background', async () => {
    openHome();
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(10 * KITCHEN_READ_MS);
    expect(reads).toBe(0);
  });
});

describe('coming back (P117.1)', () => {
  it('reads at once when the app comes back to the front, then every minute', async () => {
    openHome();
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(5 * KITCHEN_READ_MS);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(KITCHEN_READ_MS);
    expect(reads).toBe(2);
  });

  it('reads at once when the connection comes back', async () => {
    openHome();
    await vi.advanceTimersByTimeAsync(20_000);
    setConnection(false);
    await vi.advanceTimersByTimeAsync(20_000);
    setConnection(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(1);
    // The next minute counts from that read, not from the page.
    await vi.advanceTimersByTimeAsync(KITCHEN_READ_MS - 1);
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toBe(2);
  });

  it('reads at once when the sharing engine gets through again', async () => {
    const home = openHome();
    await vi.advanceTimersByTimeAsync(30_000);
    home.reconnected();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(1);
  });

  it('keeps the last facts with no connection and asks nothing of the network', async () => {
    openHome();
    setConnection(false);
    await vi.advanceTimersByTimeAsync(5 * KITCHEN_READ_MS);
    expect(reads).toBe(0);
    setConnection(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(1);
  });

  it('makes one read of one reconnect, however many signals say so', async () => {
    const home = openHome();
    await vi.advanceTimersByTimeAsync(30_000);
    setConnection(true);
    await vi.advanceTimersByTimeAsync(1_200);
    home.reconnected();
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(1);
  });

  it('reads nothing at once right after the page render', async () => {
    openHome();
    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(0);
  });
});

describe('holding an order (P117.2, P118.1)', () => {
  it('reads nothing extra while an offer is open or he holds an order', async () => {
    const home = openHome();
    await vi.advanceTimersByTimeAsync(30_000);
    home.setFront(false);
    await vi.advanceTimersByTimeAsync(20 * KITCHEN_READ_MS);
    setVisibility('hidden');
    setVisibility('visible');
    setConnection(false);
    setConnection(true);
    home.reconnected();
    await vi.advanceTimersByTimeAsync(KITCHEN_READ_MS);
    expect(reads).toBe(0);
  });

  it('after a delivery, the page refresh is the read and the minute counts from it', async () => {
    const home = openHome();
    home.setFront(false);
    await vi.advanceTimersByTimeAsync(25 * KITCHEN_READ_MS);
    // The delivery ends: the page is read again (as built), then the idle screen is in front.
    home.fresh();
    home.setFront(true);
    await vi.advanceTimersByTimeAsync(KITCHEN_READ_MS - 1);
    expect(reads).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toBe(1);
  });

  it('reads at once when an offer goes and the minute is already up', async () => {
    const home = openHome();
    await vi.advanceTimersByTimeAsync(45_000);
    home.setFront(false);
    await vi.advanceTimersByTimeAsync(40_000);
    home.setFront(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(1);
  });

  it('a stopped watch reads nothing', async () => {
    const home = openHome();
    home.stop();
    watch = null;
    await vi.advanceTimersByTimeAsync(5 * KITCHEN_READ_MS);
    setVisibility('hidden');
    setVisibility('visible');
    setConnection(true);
    expect(reads).toBe(0);
  });
});

// ------------------------------------------------------------------ the read itself

const KITCHEN: PartnerKitchen = {
  isOpen: false,
  offlineLine: 'Foodz Kitchen is closed · opens 11 am today',
  onlineLine: 'Foodz Kitchen is closed. Orders start when it opens at 11 am today.',
  point: { lat: 42.3505, lng: -71.045 },
  radiusKm: 10,
  timeZone: 'America/New_York',
};

const homeBody = (kitchen: unknown) => ({
  screen: 'home',
  partner: { id: 'partner-1', name: 'Luis Ortega' },
  availability: { online: true },
  kitchen,
});

describe("the kitchen's facts from the partner's own read", () => {
  it('takes the kitchen from a home answer, and nothing else', () => {
    expect(kitchenFrom(homeBody({ ...KITCHEN, extra: 'ignored' }))).toEqual(KITCHEN);
  });

  it('takes nothing from another screen or a malformed answer', () => {
    expect(kitchenFrom({ screen: 'suspended', kitchen: KITCHEN })).toBeNull();
    expect(kitchenFrom(homeBody({ ...KITCHEN, isOpen: 'yes' }))).toBeNull();
    expect(kitchenFrom(homeBody({ ...KITCHEN, point: null }))).toBeNull();
    expect(kitchenFrom(null)).toBeNull();
    expect(kitchenFrom('<!doctype html>')).toBeNull();
  });

  it('compares the facts by value', () => {
    expect(sameKitchen(KITCHEN, { ...KITCHEN, point: { ...KITCHEN.point } })).toBe(true);
    expect(sameKitchen(KITCHEN, { ...KITCHEN, isOpen: true })).toBe(false);
    expect(sameKitchen(KITCHEN, { ...KITCHEN, onlineLine: 'Foodz Kitchen is open' })).toBe(false);
    expect(sameKitchen(KITCHEN, { ...KITCHEN, point: { lat: 42.351, lng: -71.045 } })).toBe(false);
    expect(sameKitchen(KITCHEN, { ...KITCHEN, radiusKm: 7 })).toBe(false);
  });

  it("asks GET /api/v1/partner/me, uncached, with the session's cookie", async () => {
    vi.useRealTimers();
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json(homeBody(KITCHEN)));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(readKitchenFacts()).resolves.toEqual(KITCHEN);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/partner/me',
        expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('gives nothing for a refusal, a limit or no connection', async () => {
    vi.useRealTimers();
    const answers: (typeof fetch)[] = [
      async () => Response.json({ code: 'UNAUTHENTICATED' }, { status: 401 }),
      async () => Response.json({ code: 'RATE_LIMITED' }, { status: 429 }),
      async () => new Response('oops', { status: 500 }),
      async () => {
        throw new TypeError('Failed to fetch');
      },
    ];
    try {
      for (const answer of answers) {
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(answer));
        await expect(readKitchenFacts()).resolves.toBeNull();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
