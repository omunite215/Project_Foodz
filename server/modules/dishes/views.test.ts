import { describe, expect, it } from 'vitest';
import type { EventRecord, PhotoRecord } from './repo';
import {
  dishActions,
  flagsOf,
  inTab,
  matchesFix,
  type MenuClock,
  type MenuViewer,
  nameFor,
  photoViewOf,
  problemsOf,
  restorable,
  soldOutViewOf,
  sortDishes,
  type SortFacts,
  undoOf,
} from './views';

const ZONE = 'America/New_York';
// Friday 2026-12-11, 5:20 pm in New York; the store opened at 11 am.
const NOW = new Date('2026-12-11T22:20:00Z');
const OPENED = new Date('2026-12-11T16:00:00Z');
const CLOCK: MenuClock = { zone: ZONE, todayOpensAt: OPENED, now: NOW };

const ADMIN: MenuViewer = {
  userId: 'admin',
  isDemo: false,
  canCreate: true,
  canUpdate: true,
  canPrice: true,
  canDelete: true,
  canSwitch: true,
};
const EDITOR: MenuViewer = {
  ...ADMIN,
  userId: 'editor',
  canPrice: false,
  canDelete: false,
  canSwitch: false,
};
const DEMO: MenuViewer = {
  userId: 'demo',
  isDemo: true,
  canCreate: false,
  canUpdate: false,
  canPrice: false,
  canDelete: false,
  canSwitch: false,
};

function photo(overrides: Partial<PhotoRecord> = {}): PhotoRecord {
  return {
    id: 'p1',
    menuItemId: 'd1',
    position: 1,
    url: 'https://files.example.com/menu/p1.webp',
    uploadId: 'u1',
    madeAs: 'CUTOUT',
    alt: null,
    decorative: true,
    creditSource: 'OWN',
    creditAuthor: 'Foodz',
    creditAuthorUrl: null,
    creditOriginalUrl: null,
    creditTitle: null,
    creditLicense: null,
    addedById: 'editor',
    addedAt: new Date('2026-12-11T21:48:00Z'),
    removedAt: null,
    removedById: null,
    fileDeletedAt: null,
    upload: { width: 1200, height: 1200 },
    ...overrides,
  };
}

describe('actions', () => {
  it('gives an admin every action the state allows', () => {
    expect(dishActions(ADMIN, { state: 'on', isAvailable: true })).toEqual({
      open: true,
      viewOnSite: true,
      duplicate: true,
      changePrice: true,
      markSoldOut: true,
      backOn: false,
      hide: true,
      putBack: false,
      putOn: false,
      delete: true,
      readOnly: false,
    });
    expect(dishActions(ADMIN, { state: 'on', isAvailable: false })).toMatchObject({
      markSoldOut: false,
      backOn: true,
    });
    expect(dishActions(ADMIN, { state: 'draft', isAvailable: true })).toMatchObject({
      viewOnSite: false,
      changePrice: false,
      hide: false,
      putOn: true,
    });
    expect(dishActions(ADMIN, { state: 'hidden', isAvailable: true })).toMatchObject({
      changePrice: true,
      putBack: true,
      hide: false,
    });
  });

  it('keeps the price, sold out and delete from a content editor', () => {
    expect(dishActions(EDITOR, { state: 'on', isAvailable: true })).toMatchObject({
      changePrice: false,
      markSoldOut: false,
      backOn: false,
      delete: false,
      hide: true,
      duplicate: true,
    });
  });

  it('lets the demo admin only open and view', () => {
    expect(dishActions(DEMO, { state: 'on', isAvailable: false })).toEqual({
      open: true,
      viewOnSite: true,
      duplicate: false,
      changePrice: false,
      markSoldOut: false,
      backOn: false,
      hide: false,
      putBack: false,
      putOn: false,
      delete: false,
      readOnly: true,
    });
  });
});

describe('names', () => {
  it('masks history names for the demo admin, except its own', () => {
    expect(nameFor(DEMO, 'editor', 'Taylor Brooks')).toBe('T•••');
    expect(nameFor(DEMO, 'demo', 'Foodz Demo')).toBe('Foodz Demo');
    expect(nameFor(ADMIN, 'editor', 'Taylor Brooks')).toBe('Taylor Brooks');
  });
});

describe('sold out', () => {
  const names = new Map([['k1', 'Alex Kim']]);
  const roles = new Map([['k1', 'kitchen']]);

  it('words a mark from today', () => {
    const view = soldOutViewOf(
      { isAvailable: false, soldOutAt: new Date('2026-12-11T23:10:00Z'), soldOutById: 'k1' },
      names,
      roles,
      CLOCK,
    );
    expect(view).toMatchObject({
      byName: 'Alex Kim',
      byRole: 'kitchen',
      beforeToday: false,
      days: 0,
      words: 'Sold out since 6:10 pm · Alex Kim (Kitchen)',
    });
  });

  it('counts the days of a mark from before today, and a mark with no time as old', () => {
    expect(
      soldOutViewOf(
        { isAvailable: false, soldOutAt: new Date('2026-12-07T23:40:00Z'), soldOutById: 'k1' },
        names,
        roles,
        CLOCK,
      ),
    ).toMatchObject({ beforeToday: true, days: 4 });
    expect(
      soldOutViewOf(
        { isAvailable: false, soldOutAt: null, soldOutById: null },
        names,
        roles,
        CLOCK,
      ),
    ).toMatchObject({ since: null, beforeToday: true, byName: null, words: 'Sold out' });
    expect(
      soldOutViewOf({ isAvailable: true, soldOutAt: null, soldOutById: null }, names, roles, CLOCK),
    ).toBeNull();
  });
});

describe('photos', () => {
  it('says a small photo may look soft, and a seeded one has no size', () => {
    expect(photoViewOf(photo({ upload: { width: 700, height: 900 } }), null, CLOCK).soft).toBe(
      true,
    );
    expect(photoViewOf(photo(), 'Taylor Brooks', CLOCK)).toMatchObject({
      soft: false,
      madeAs: 'cutout',
      madeWords: 'Cut-out · added by Taylor Brooks · 4:48 pm',
      creditLine: null,
    });
    const seeded = photoViewOf(
      photo({
        madeAs: 'SEEDED',
        uploadId: null,
        upload: null,
        creditSource: null,
        creditAuthor: null,
      }),
      null,
      CLOCK,
    );
    expect(seeded).toMatchObject({ soft: false, width: null, credit: null, madeAs: 'seeded' });
  });

  it('words the credit line of a site photo', () => {
    const view = photoViewOf(
      photo({
        creditSource: 'UNSPLASH',
        creditAuthor: 'Jane Doe',
        creditOriginalUrl: 'https://unsplash.com/photos/abc',
        creditLicense: 'UNSPLASH',
      }),
      null,
      CLOCK,
    );
    expect(view.creditLine).toMatchObject({ form: 'site', author: { text: 'Jane Doe' } });
  });

  it('puts back a removed photo for 30 days while its file is kept', () => {
    const removedAt = new Date(NOW.getTime() - 29 * 86_400_000);
    expect(restorable({ removedAt, fileDeletedAt: null }, NOW)).toBe(true);
    expect(restorable({ removedAt, fileDeletedAt: NOW }, NOW)).toBe(false);
    expect(
      restorable(
        { removedAt: new Date(NOW.getTime() - 31 * 86_400_000), fileDeletedAt: null },
        NOW,
      ),
    ).toBe(false);
    expect(restorable({ removedAt: null, fileDeletedAt: null }, NOW)).toBe(false);
  });
});

describe('flags and problems', () => {
  const oldMark = {
    since: '2026-12-07T23:40:00.000Z',
    byName: null,
    byRole: null,
    beforeToday: true,
    days: 4,
    words: '',
    spoken: '',
  };

  it('flags no photo, a seeded photo, a new photo without a credit and an old mark', () => {
    expect(flagsOf({ title: 'Kimchi', state: 'on' }, [], null, CLOCK).map((f) => f.kind)).toEqual([
      'noPhoto',
    ]);
    const flags = flagsOf(
      { title: 'Japchae', state: 'on' },
      [
        { madeAs: 'SEEDED', creditSource: null },
        { madeAs: 'CUTOUT', creditSource: null },
      ],
      oldMark,
      CLOCK,
    );
    expect(flags.map((f) => f.kind)).toEqual(['creditMissing', 'creditMissingNew', 'oldSoldOut']);
    expect(flags[1]?.words).toBe(
      'Credit missing: photo 2 needs a credit before Japchae goes on the menu.',
    );
    expect(flags[2]?.short).toBe('Sold out 4 days');
    // A hidden dish's old mark isn't the menu's problem.
    expect(flagsOf({ title: 'Bulgogi', state: 'hidden' }, [photo()], oldMark, CLOCK)).toEqual([]);
  });

  it('filters by a fix', () => {
    const flags = flagsOf({ title: 'Kimchi', state: 'on' }, [], null, CLOCK);
    expect(matchesFix(flags, 'no-photo')).toBe(true);
    expect(matchesFix(flags, 'no-credit')).toBe(false);
    expect(matchesFix(flags, null)).toBe(true);
  });

  it('sums the problems line for dishes on the menu', () => {
    expect(
      problemsOf([
        { photos: [], soldOut: null },
        { photos: [{ creditSource: null }, { creditSource: null }], soldOut: oldMark },
        { photos: [{ creditSource: 'OWN' }], soldOut: { ...oldMark, days: 2 } },
      ]),
    ).toEqual({ noPhoto: 1, noCredit: 2, oldSoldOut: 2, oldSoldOutDays: 4 });
  });
});

const sortFacts = (id: string, overrides: Partial<SortFacts> = {}): SortFacts => ({
  id,
  title: id,
  cuisine: 'KOREAN',
  position: 1024,
  priceCents: 1299,
  editedAt: NOW,
  orderedCount: 0,
  ratingAvg: 0,
  ratingCount: 0,
  isAvailable: true,
  soldOutAt: null,
  ...overrides,
});

describe('tabs and sorting', () => {
  it('counts a sold-out dish on the menu in both first tabs, and a hidden one only there', () => {
    const soldOut = { state: 'on' as const, isAvailable: false };
    expect(inTab('on', soldOut) && inTab('soldout', soldOut)).toBe(true);
    const hidden = { state: 'hidden' as const, isAvailable: false };
    expect([inTab('on', hidden), inTab('soldout', hidden), inTab('hidden', hidden)]).toEqual([
      false,
      false,
      true,
    ]);
    expect(inTab('drafts', { state: 'draft', isAvailable: true })).toBe(true);
  });

  it('sorts as customers see it: category, sold-out ones last, then position', () => {
    const rows = [
      sortFacts('pho', { cuisine: 'VIETNAMESE' }),
      sortFacts('kimchi', { position: 2048 }),
      sortFacts('naengmyeon', { position: 1024, isAvailable: false }),
      sortFacts('bulgogi', { position: 3072 }),
      sortFacts('padthai', { cuisine: 'THAI' }),
    ];
    expect(sortDishes(rows, 'menu', 'asc').map((r) => r.id)).toEqual([
      'kimchi',
      'bulgogi',
      'naengmyeon',
      'padthai',
      'pho',
    ]);
  });

  it('sorts by price either way, ties by name, and the longest sold out first', () => {
    const rows = [
      sortFacts('b', { priceCents: 999 }),
      sortFacts('a', { priceCents: 999 }),
      sortFacts('c', { priceCents: 1999 }),
    ];
    expect(sortDishes(rows, 'price', 'desc').map((r) => r.id)).toEqual(['c', 'a', 'b']);
    const marks = [
      sortFacts('today', { isAvailable: false, soldOutAt: NOW }),
      sortFacts('available'),
      sortFacts('monday', { isAvailable: false, soldOutAt: new Date('2026-12-07T23:40:00Z') }),
      sortFacts('untimed', { isAvailable: false }),
    ];
    expect(sortDishes(marks, 'sold-out-longest', 'asc').map((r) => r.id)).toEqual([
      'untimed',
      'monday',
      'today',
      'available',
    ]);
  });
});

const event = (overrides: Partial<EventRecord> = {}) => ({
  id: 'e1',
  kind: 'hidden',
  version: 3,
  changes: {},
  undoUntil: new Date(NOW.getTime() + 8000),
  ...overrides,
});

describe('undo', () => {
  const dish = {
    title: 'Bulgogi',
    priceCents: 2399,
    version: 3,
    isAvailable: true,
    state: 'hidden' as const,
  };

  it('offers the Undo while its window lasts and the dish is still as the step left it', () => {
    expect(undoOf(event(), dish, NOW)).toEqual({
      eventId: 'e1',
      until: new Date(NOW.getTime() + 8000).toISOString(),
      at: NOW.toISOString(),
      step: 'hidden',
      label: 'Undo hiding Bulgogi',
    });
    expect(undoOf(event(), { ...dish, state: 'on' }, NOW)).toBeNull();
    expect(undoOf(event({ undoUntil: new Date(NOW.getTime() - 1) }), dish, NOW)).toBeNull();
    expect(undoOf(event({ undoUntil: null }), dish, NOW)).toBeNull();
    expect(undoOf(event({ kind: 'saved' }), dish, NOW)).toBeNull();
  });

  it('drops a price Undo once the price moved again, and a photo Undo after another save', () => {
    const price = event({ kind: 'price-changed', changes: { from: 2199, to: 2399 } });
    expect(undoOf(price, dish, NOW)?.step).toBe('price');
    expect(undoOf(price, { ...dish, priceCents: 2499 }, NOW)).toBeNull();
    const removed = event({ kind: 'photo-removed', version: 3 });
    expect(undoOf(removed, dish, NOW)?.step).toBe('photo-removed');
    expect(undoOf(removed, { ...dish, version: 4 }, NOW)).toBeNull();
  });
});
