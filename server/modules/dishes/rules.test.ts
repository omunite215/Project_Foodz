import { describe, expect, it } from 'vitest';
import {
  changedFields,
  creditProblems,
  creditRequired,
  dishesHaveRoom,
  duplicateFlavors,
  endOfTab,
  hasBeenOnMenu,
  menuHasRoom,
  missingOf,
  needsDescription,
  normalizeTags,
  photoDiff,
  placeInTab,
  priceChangeFacts,
  sameName,
  soldOutOf,
  spacedPositions,
  specialsHaveRoom,
  stateOf,
  storeDaysBetween,
  undoOpen,
} from './rules';
import type { PhotoCreditInput, PhotoInput } from './schema';

const NEW_YORK = 'America/New_York';
const at = (iso: string) => new Date(iso);

describe('stateOf', () => {
  it('is a draft until first put on the menu', () => {
    expect(stateOf({ publishedAt: null, hiddenAt: null })).toBe('draft');
    expect(hasBeenOnMenu({ publishedAt: null })).toBe(false);
  });

  it('is on the menu once published and not hidden', () => {
    expect(stateOf({ publishedAt: at('2026-12-01T12:00:00Z'), hiddenAt: null })).toBe('on');
    expect(hasBeenOnMenu({ publishedAt: at('2026-12-01T12:00:00Z') })).toBe(true);
  });

  it('is hidden once published and hidden', () => {
    expect(
      stateOf({ publishedAt: at('2026-12-01T12:00:00Z'), hiddenAt: at('2026-12-02T12:00:00Z') }),
    ).toBe('hidden');
  });
});

describe('storeDaysBetween', () => {
  it('counts calendar days in the store zone, not 24-hour spans', () => {
    // 23:30 one night to 00:30 the next morning is one day.
    expect(storeDaysBetween(at('2027-01-11T04:30:00Z'), at('2027-01-11T05:30:00Z'), NEW_YORK)).toBe(
      1,
    );
    expect(storeDaysBetween(at('2027-01-11T14:00:00Z'), at('2027-01-11T22:00:00Z'), NEW_YORK)).toBe(
      0,
    );
  });

  it('never goes below zero', () => {
    expect(storeDaysBetween(at('2027-01-12T14:00:00Z'), at('2027-01-10T14:00:00Z'), NEW_YORK)).toBe(
      0,
    );
  });
});

describe('soldOutOf', () => {
  // Monday 2027-01-11, the store opens at 11:00 New York (16:00Z).
  const opensAt = at('2027-01-11T16:00:00Z');
  const now = at('2027-01-11T18:00:00Z');

  it('is null when the dish is available', () => {
    expect(soldOutOf({ isAvailable: true, soldOutAt: null }, opensAt, now, NEW_YORK)).toBeNull();
  });

  it('is from today when marked after today opened', () => {
    const soldOutAt = at('2027-01-11T17:00:00Z');
    expect(soldOutOf({ isAvailable: false, soldOutAt }, opensAt, now, NEW_YORK)).toEqual({
      since: soldOutAt,
      beforeToday: false,
      days: 0,
    });
  });

  it('is from before today when marked yesterday', () => {
    const soldOutAt = at('2027-01-11T02:00:00Z'); // 21:00 the evening before
    expect(soldOutOf({ isAvailable: false, soldOutAt }, opensAt, now, NEW_YORK)).toEqual({
      since: soldOutAt,
      beforeToday: true,
      days: 1,
    });
  });

  it('counts four days', () => {
    const soldOutAt = at('2027-01-07T20:00:00Z');
    expect(soldOutOf({ isAvailable: false, soldOutAt }, opensAt, now, NEW_YORK)?.days).toBe(4);
  });

  it('is from before today when marked this morning before opening', () => {
    const soldOutAt = at('2027-01-11T14:00:00Z');
    const result = soldOutOf({ isAvailable: false, soldOutAt }, opensAt, now, NEW_YORK);
    expect(result).toMatchObject({ beforeToday: true, days: 0 });
  });

  it('counts a mark with no time, or no opening to compare with, as old', () => {
    expect(soldOutOf({ isAvailable: false, soldOutAt: null }, opensAt, now, NEW_YORK)).toEqual({
      since: null,
      beforeToday: true,
      days: 0,
    });
    const soldOutAt = at('2027-01-11T17:00:00Z');
    expect(soldOutOf({ isAvailable: false, soldOutAt }, null, now, NEW_YORK)?.beforeToday).toBe(
      true,
    );
  });

  it('counts store days across the spring clock change', () => {
    // 18:00 EST Saturday 13 March (23:00Z, the 13th) to 20:30 EDT Sunday (00:30Z, the 15th).
    const soldOutAt = at('2027-03-13T23:00:00Z');
    const sunday = at('2027-03-15T00:30:00Z');
    const sundayOpens = at('2027-03-14T15:00:00Z');
    expect(soldOutOf({ isAvailable: false, soldOutAt }, sundayOpens, sunday, NEW_YORK)).toEqual({
      since: soldOutAt,
      beforeToday: true,
      days: 1,
    });
  });

  it('counts store days across the autumn clock change', () => {
    // 12:00 EDT Saturday 6 November to 23:30 EST Sunday (04:30Z, the 8th).
    const soldOutAt = at('2027-11-06T16:00:00Z');
    const sunday = at('2027-11-08T04:30:00Z');
    expect(storeDaysBetween(soldOutAt, sunday, NEW_YORK)).toBe(1);
  });
});

describe('priceChangeFacts', () => {
  it('words a cut', () => {
    expect(priceChangeFacts(1299, 1199)).toEqual({ percent: -7, cut: true, large: false });
  });

  it('words a rise', () => {
    expect(priceChangeFacts(1199, 1299)).toEqual({ percent: 8, cut: false, large: false });
  });

  it('flags $21.99 to $2.19 as a 90% cut', () => {
    expect(priceChangeFacts(2199, 219)).toEqual({ percent: -90, cut: true, large: true });
  });

  it('does not ask at exactly 50% either way, and asks just past it', () => {
    expect(priceChangeFacts(1000, 500).large).toBe(false);
    expect(priceChangeFacts(1000, 1500).large).toBe(false);
    expect(priceChangeFacts(1000, 499).large).toBe(true);
    expect(priceChangeFacts(1000, 1501).large).toBe(true);
  });

  it('rounds toward zero after the first decimal', () => {
    expect(priceChangeFacts(300, 200).percent).toBe(-33);
    expect(priceChangeFacts(300, 400).percent).toBe(33);
  });

  it('is no change for the same price', () => {
    expect(priceChangeFacts(1299, 1299)).toEqual({ percent: 0, cut: false, large: false });
  });
});

describe('tags, names and flavors', () => {
  it('ticks Vegetarian with Vegan and keeps the enum order once each', () => {
    expect(normalizeTags(['SPICY', 'VEGAN'])).toEqual(['VEGETARIAN', 'VEGAN', 'SPICY']);
    expect(normalizeTags(['SPICY', 'SPICY'])).toEqual(['SPICY']);
    expect(normalizeTags([])).toEqual([]);
  });

  it('compares names without case or accents', () => {
    expect(sameName('Pho Bo', 'Phở Bò')).toBe(true);
    expect(sameName('Bánh Đúc', 'banh duc')).toBe(true);
    expect(sameName('Pad Thai', 'Pad See Ew')).toBe(false);
  });

  it('finds repeated flavors after their first use', () => {
    expect(duplicateFlavors(['Lime', 'Chili', 'lime', 'Nước chấm', 'nuoc cham'])).toEqual([2, 4]);
    expect(duplicateFlavors(['Lime', 'Chili'])).toEqual([]);
  });
});

const credit = (over: Partial<PhotoCreditInput> = {}): PhotoCreditInput => ({
  source: 'FLICKR',
  author: 'Ana Ruiz',
  authorUrl: 'https://www.flickr.com/people/ana',
  originalUrl: 'https://www.flickr.com/photos/ana/1',
  title: 'Japchae',
  license: 'CC_BY_2_0',
  ...over,
});

describe('creditProblems', () => {
  const field = 'photos.1.credit';

  it('asks nothing of our own photos', () => {
    expect(
      creditProblems(credit({ source: 'OWN', author: null, originalUrl: null }), field),
    ).toEqual([]);
  });

  it('accepts a full CC BY credit, and CC0 without a title', () => {
    expect(creditProblems(credit(), field)).toEqual([]);
    expect(creditProblems(credit({ license: 'CC0_1_0', title: null }), field)).toEqual([]);
  });

  it('needs the original link for Unsplash and Pexels, and no license', () => {
    expect(
      creditProblems(credit({ source: 'UNSPLASH', license: null, title: null }), field),
    ).toEqual([]);
    expect(
      creditProblems(credit({ source: 'PEXELS', license: null, originalUrl: null }), field),
    ).toEqual([{ field: `${field}.originalUrl`, code: 'PHOTO_CREDIT_REQUIRED', why: 'original' }]);
  });

  it('needs an author', () => {
    expect(creditProblems(credit({ author: null }), field)).toEqual([
      { field: `${field}.author`, code: 'PHOTO_CREDIT_REQUIRED', why: 'author' },
    ]);
  });

  it.each([
    ['CC_BY_SA', 'CC_BY_SA'],
    ['CC_BY_NC', 'CC_BY_NC'],
    ['CC_BY_ND', 'CC_BY_ND'],
    ['ALL_RIGHTS_RESERVED', 'ALL_RIGHTS_RESERVED'],
    ['UNKNOWN', 'UNKNOWN'],
  ] as const)('refuses %s', (license, why) => {
    expect(creditProblems(credit({ license }), field)).toEqual([
      { field: `${field}.license`, code: 'LICENSE_NOT_ALLOWED', why },
    ]);
  });

  it('asks for a license from Flickr, Wikimedia and elsewhere', () => {
    for (const source of ['FLICKR', 'WIKIMEDIA', 'OTHER'] as const) {
      expect(creditProblems(credit({ source, license: null }), field)).toEqual([
        { field: `${field}.license`, code: 'LICENSE_NOT_ALLOWED', why: 'missing' },
      ]);
    }
  });

  it('asks for the title of a CC BY photo', () => {
    expect(creditProblems(credit({ license: 'CC_BY_4_0', title: null }), field)).toEqual([
      { field: `${field}.title`, code: 'PHOTO_CREDIT_REQUIRED', why: 'title' },
    ]);
  });

  it.each([
    'http://www.flickr.com/photos/ana/1',
    'javascript:alert(1)',
    'https://user@www.flickr.com/photos',
    'https://localhost/photo',
    `https://www.flickr.com/${'a'.repeat(2048)}`,
  ])('refuses the link %s', (link) => {
    expect(creditProblems(credit({ authorUrl: link, originalUrl: link }), field)).toEqual([
      { field: `${field}.authorUrl`, code: 'CREDIT_LINK_INVALID' },
      { field: `${field}.originalUrl`, code: 'CREDIT_LINK_INVALID' },
    ]);
  });

  it('lists every problem together', () => {
    expect(
      creditProblems(credit({ author: null, originalUrl: null, license: 'CC_BY_NC' }), field),
    ).toHaveLength(3);
  });
});

describe('when a credit and a description are needed', () => {
  it('needs a credit for a non-seeded photo once the dish is on the menu after the write', () => {
    expect(creditRequired('cutout', true)).toBe(true);
    expect(creditRequired('circle', true)).toBe(true);
    expect(creditRequired('cutout', false)).toBe(false);
    expect(creditRequired('seeded', true)).toBe(false);
  });

  it('lets the cover be decorative or described', () => {
    expect(needsDescription(0, { alt: null, decorative: true, madeAs: 'cutout' })).toBe(false);
    expect(needsDescription(0, { alt: 'Japchae', decorative: false, madeAs: 'cutout' })).toBe(
      false,
    );
    expect(needsDescription(0, { alt: null, decorative: false, madeAs: 'cutout' })).toBe(true);
  });

  it('needs photos 2 to 6 described, seeded ones excepted', () => {
    expect(needsDescription(1, { alt: null, decorative: true, madeAs: 'circle' })).toBe(true);
    expect(needsDescription(5, { alt: 'From above', decorative: false, madeAs: 'cutout' })).toBe(
      false,
    );
    expect(needsDescription(1, { alt: null, decorative: false, madeAs: 'seeded' })).toBe(false);
  });
});

const photo = {
  keep: (photoId: string): PhotoInput => ({
    kind: 'keep',
    photoId,
    alt: null,
    decorative: true,
    credit: null,
  }),
  add: (uploadId: string): PhotoInput => ({
    kind: 'new',
    uploadId,
    alt: null,
    decorative: true,
    credit: null,
  }),
  restore: (photoId: string): PhotoInput => ({
    kind: 'restore',
    photoId,
    alt: null,
    decorative: true,
    credit: null,
  }),
};

describe('photoDiff', () => {
  it('keeps every photo in place', () => {
    expect(photoDiff(['a', 'b'], [photo.keep('a'), photo.keep('b')])).toEqual({
      kept: ['a', 'b'],
      added: [],
      restored: [],
      removed: [],
      reordered: false,
      coverChanged: false,
    });
  });

  it('adds new uploads and restores removed photos', () => {
    const diff = photoDiff(['a'], [photo.keep('a'), photo.add('u1'), photo.restore('r1')]);
    expect(diff).toMatchObject({ added: ['u1'], restored: ['r1'], removed: [], reordered: false });
  });

  it('notices a reorder and a new cover', () => {
    expect(
      photoDiff(['a', 'b', 'c'], [photo.keep('c'), photo.keep('a'), photo.keep('b')]),
    ).toMatchObject({ reordered: true, coverChanged: true });
  });

  it('removes the live photos left out, without calling it a reorder', () => {
    expect(photoDiff(['a', 'b', 'c'], [photo.keep('a'), photo.keep('c')])).toMatchObject({
      removed: ['b'],
      reordered: false,
      coverChanged: false,
    });
  });

  it('sees a new upload in front as a new cover', () => {
    expect(photoDiff(['a'], [photo.add('u1'), photo.keep('a')])).toMatchObject({
      coverChanged: true,
      reordered: false,
    });
  });

  it('removes every photo when the list is empty', () => {
    expect(photoDiff(['a', 'b'], [])).toMatchObject({ removed: ['a', 'b'], coverChanged: true });
    expect(photoDiff([], [])).toMatchObject({ removed: [], coverChanged: false });
  });
});

describe('positions', () => {
  it('puts a dish after the last one in its tab', () => {
    expect(endOfTab([])).toBe(1024);
    expect(endOfTab([1024, 4096, 2048])).toBe(5120);
  });

  it('re-spaces a saved tab order', () => {
    expect(spacedPositions(['c', 'a', 'b'])).toEqual([
      { id: 'c', position: 1024 },
      { id: 'a', position: 2048 },
      { id: 'b', position: 3072 },
    ]);
  });

  it('places a dish in the storefront order, ties by name then id', () => {
    const tab = [
      { id: 'x', position: 2048, title: 'Japchae' },
      { id: 'y', position: 1024, title: 'Bulgogi' },
      { id: 'z', position: 2048, title: 'Bibimbap' },
    ];
    expect(placeInTab('y', tab)).toBe(1);
    expect(placeInTab('z', tab)).toBe(2);
    expect(placeInTab('x', tab)).toBe(3);
    expect(placeInTab('missing', tab)).toBeNull();
  });
});

describe('undoOpen', () => {
  const until = at('2026-12-08T12:00:10Z');

  it('is open up to and at the last second on the database clock', () => {
    expect(undoOpen(until, at('2026-12-08T12:00:05Z'))).toBe(true);
    expect(undoOpen(until, until)).toBe(true);
  });

  it('is closed after it, or with no window', () => {
    expect(undoOpen(until, at('2026-12-08T12:00:10.001Z'))).toBe(false);
    expect(undoOpen(null, at('2026-12-08T12:00:05Z'))).toBe(false);
  });
});

describe('limits', () => {
  it('has room below each limit and none at it', () => {
    expect(menuHasRoom(99)).toBe(true);
    expect(menuHasRoom(100)).toBe(false);
    expect(dishesHaveRoom(299)).toBe(true);
    expect(dishesHaveRoom(300)).toBe(false);
    expect(specialsHaveRoom(5)).toBe(true);
    expect(specialsHaveRoom(6)).toBe(false);
  });
});

describe('changedFields', () => {
  it('names the fields whose values differ, arrays by content', () => {
    expect(
      changedFields(
        { title: 'Japchae', flavors: ['Garlic'], prepMinutes: 15 },
        { title: 'Japchae', flavors: ['Garlic', 'Sesame'], prepMinutes: 20 },
      ),
    ).toEqual(['flavors', 'prepMinutes']);
  });

  it('is empty when nothing changed', () => {
    expect(changedFields({ title: 'Japchae', tags: [] }, { title: 'Japchae', tags: [] })).toEqual(
      [],
    );
  });
});

const photoFacts = (position: number, overrides = {}) => ({
  position,
  decorative: false,
  alt: 'Japchae from above',
  madeAs: 'cutout' as const,
  credited: true,
  ...overrides,
});

describe('missingOf', () => {
  const dish = {
    title: 'Japchae',
    priceCents: 1499,
    description: 'Sweet potato noodles with vegetables and sesame.',
    isSpecial: false,
  };
  it('is empty for a dish ready for the menu, with or without photos', () => {
    expect(missingOf(dish, [], 0)).toEqual([]);
    expect(
      missingOf(dish, [photoFacts(1, { alt: null, decorative: true }), photoFacts(2)], 5),
    ).toEqual([]);
  });

  it('lists what is missing in the order the database checks it', () => {
    expect(
      missingOf(
        { ...dish, description: 'Too short', isSpecial: true },
        [photoFacts(1, { alt: null }), photoFacts(2, { credited: false, alt: null })],
        6,
      ),
    ).toEqual([
      { field: 'description', why: 'description' },
      { field: 'photos.0.alt', why: 'alt', position: 1 },
      { field: 'photos.1.alt', why: 'alt', position: 2 },
      { field: 'photos.1.credit', why: 'credit', position: 2 },
      { field: 'isSpecial', why: 'specials' },
    ]);
  });

  it('lets seeded photos past the cover through without a description or a credit', () => {
    expect(
      missingOf(
        dish,
        [
          photoFacts(1, { decorative: true, alt: null }),
          photoFacts(2, { madeAs: 'seeded', alt: null, credited: false }),
        ],
        0,
      ),
    ).toEqual([]);
  });
});
