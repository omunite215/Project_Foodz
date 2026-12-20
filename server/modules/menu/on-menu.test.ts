import { describe, expect, it } from 'vitest';
import type { CreditLine } from '@/lib/photo-credit';
import type { Cuisine } from '@/server/db/enums';
import type { CatalogSnapshot, SnapshotCampaign, SnapshotDish } from './catalog';
import {
  cuisineCountsFrom,
  dishFrom,
  menuFrom,
  offersFrom,
  photoCreditsFrom,
  resolveDishAddress,
  soldOutWhen,
  todayOpensAt,
} from './service';

/*
 * The storefront's F12.5 derivations from one snapshot (contract §8.2–§8.4): only dishes on the
 * menu are in it; hidden ones keep their addresses for S2.3's page; drafts are nowhere.
 */

// Friday 2026-12-11, 5:20 pm in New York; the store opens at 11:00 (16:00Z).
const NOW = new Date('2026-12-11T22:20:00Z');
const OPENS = new Date('2026-12-11T16:00:00Z');
const HOURS = {
  mon: { open: '11:00', close: '22:00' },
  tue: { open: '11:00', close: '22:00' },
  wed: { open: '11:00', close: '22:00' },
  thu: { open: '11:00', close: '22:00' },
  fri: { open: '11:00', close: '22:00' },
  sat: { open: '11:00', close: '22:00' },
  sun: null,
};

const dish = (slug: string, over: Partial<SnapshotDish> = {}): SnapshotDish => ({
  id: `id-${slug}`,
  slug,
  title: slug.replaceAll('-', ' '),
  cuisine: 'KOREAN',
  priceCents: 1299,
  images: [`/Menu/${slug}.svg`],
  ratingAvg: 4.5,
  ratingCount: 10,
  isSpecial: false,
  isAvailable: true,
  description: 'A dish described at length.',
  flavors: [],
  prepMinutes: 15,
  soldCount: 1,
  photos: [],
  tags: [],
  position: 1024,
  soldOutAt: null,
  ...over,
});

const credit: CreditLine = {
  form: 'site',
  author: { text: 'Ana Ruiz', href: null },
  site: { text: 'Unsplash', href: 'https://unsplash.com/?utm_source=foodz&utm_medium=referral' },
  title: null,
  license: null,
  made: null,
};

const snapshot = (over: Partial<CatalogSnapshot> = {}): CatalogSnapshot => ({
  readAt: NOW.toISOString(),
  clockOffsetMs: 0,
  settings: {
    storeName: 'Foodz',
    addressText: '',
    contactPhone: '',
    contactEmail: '',
    footerLinks: [],
    timezone: 'America/New_York',
    openingHours: HOURS,
    deliveryRadiusKm: 5,
    baseDeliveryFeeCents: 199,
    perKmFeeCents: 50,
  },
  dishes: [
    dish('bulgogi'),
    dish('pad-kra-pao', { cuisine: 'THAI', title: 'Pad Kra Pao' }),
    dish('pho-bo', { cuisine: 'VIETNAMESE' }),
  ],
  bestSellerIds: [],
  campaigns: [],
  addresses: {
    'basil-pork-and-fried-eggs': { to: 'pad-kra-pao', state: 'on' },
    'mango-rice': { to: 'mango-sticky-rice', state: 'hidden' },
  },
  hiddenDishes: [{ slug: 'mango-sticky-rice', title: 'Mango Sticky Rice', cuisine: 'THAI' }],
  ...over,
});

describe('resolveDishAddress', () => {
  const catalog = snapshot();

  it('renders a dish on the menu by its address', () => {
    expect(resolveDishAddress(catalog, 'bulgogi')).toEqual({ kind: 'dish' });
  });

  it('redirects an old address of a dish on the menu, once', () => {
    expect(resolveDishAddress(catalog, 'basil-pork-and-fried-eggs')).toEqual({
      kind: 'redirect',
      to: '/menu/pad-kra-pao',
    });
  });

  it('answers a hidden dish by its address or an old one', () => {
    const hidden = { kind: 'hidden', title: 'Mango Sticky Rice', cuisine: 'THAI' };
    expect(resolveDishAddress(catalog, 'mango-sticky-rice')).toEqual(hidden);
    expect(resolveDishAddress(catalog, 'mango-rice')).toEqual(hidden);
  });

  it('answers a draft, an unknown address and capitals as nothing', () => {
    expect(resolveDishAddress(catalog, 'copy-of-kimchi')).toEqual({ kind: 'none' });
    expect(resolveDishAddress(catalog, 'nothing-here')).toEqual({ kind: 'none' });
    expect(resolveDishAddress(catalog, 'Bulgogi')).toEqual({ kind: 'none' });
    expect(resolveDishAddress(catalog, '')).toEqual({ kind: 'none' });
  });
});

describe('soldOutWhen and todayOpensAt', () => {
  it('finds the latest opening at or before the moment', () => {
    expect(todayOpensAt({ openingHours: HOURS, timezone: 'America/New_York' }, NOW)).toEqual(OPENS);
    // Before Friday's opening, Thursday's counts.
    expect(
      todayOpensAt(
        { openingHours: HOURS, timezone: 'America/New_York' },
        new Date('2026-12-11T14:00:00Z'),
      ),
    ).toEqual(new Date('2026-12-10T16:00:00Z'));
    expect(todayOpensAt({ openingHours: {}, timezone: 'America/New_York' }, NOW)).toBeNull();
    expect(todayOpensAt({ openingHours: 'broken', timezone: 'America/New_York' }, NOW)).toBeNull();
  });

  it('tells today from before today, and nothing while available', () => {
    expect(soldOutWhen({ isAvailable: true, soldOutAt: null }, OPENS)).toBeNull();
    expect(soldOutWhen({ isAvailable: false, soldOutAt: '2026-12-11T18:00:00.000Z' }, OPENS)).toBe(
      'today',
    );
    expect(soldOutWhen({ isAvailable: false, soldOutAt: '2026-12-11T16:00:00.000Z' }, OPENS)).toBe(
      'today',
    );
    expect(soldOutWhen({ isAvailable: false, soldOutAt: '2026-12-10T23:00:00.000Z' }, OPENS)).toBe(
      'earlier',
    );
    expect(soldOutWhen({ isAvailable: false, soldOutAt: null }, OPENS)).toBe('earlier');
    expect(soldOutWhen({ isAvailable: false, soldOutAt: '2026-12-11T18:00:00.000Z' }, null)).toBe(
      'earlier',
    );
  });

  it('puts tags and the sold-out timing on each card', () => {
    const catalog = snapshot({
      dishes: [
        dish('bulgogi', { tags: ['SPICY'] }),
        dish('kimchi', { isAvailable: false, soldOutAt: '2026-12-07T19:00:00.000Z' }),
      ],
    });
    expect(menuFrom(catalog, NOW).map((card) => [card.slug, card.tags, card.soldOutWhen])).toEqual([
      ['bulgogi', ['SPICY'], null],
      ['kimchi', [], 'earlier'],
    ]);
  });
});

const campaign = (cuisines: Cuisine[]): SnapshotCampaign => ({
  id: 'kbbq',
  placement: 'HOME_CAROUSEL',
  title: 'Korean BBQ weekend',
  subtitle: null,
  picture: null,
  cta: null,
  startsAt: '2026-12-01T00:00:00.000Z',
  endsAt: '2026-12-31T00:00:00.000Z',
  priority: 1024,
  dishIds: ['id-bulgogi', 'id-pad-kra-pao'],
  coupon: {
    id: 'c',
    code: 'KBBQ5',
    description: null,
    type: 'FIXED',
    value: 500,
    minSubtotalCents: 0,
    maxDiscountCents: null,
    cuisines,
    isActive: true,
    startsAt: '2026-11-01T00:00:00.000Z',
    endsAt: null,
    usageLimit: null,
    usedCount: 0,
    firstOrderOnly: false,
  },
});

describe('offersFrom', () => {
  it("gives a featured dish its campaign's offer only when the code covers its cuisine", () => {
    const korean = offersFrom(snapshot({ campaigns: [campaign(['KOREAN'])] }), NOW);
    expect([...korean.keys()]).toEqual(['id-bulgogi']);
  });

  it('covers every cuisine with an empty list', () => {
    const all = offersFrom(snapshot({ campaigns: [campaign([])] }), NOW);
    expect([...all.keys()]).toEqual(['id-bulgogi', 'id-pad-kra-pao']);
  });

  it('leaves out a featured dish that is not on the menu', () => {
    const catalog = snapshot({ campaigns: [campaign([])], dishes: [dish('pho-bo')] });
    expect(offersFrom(catalog, NOW).size).toBe(0);
  });
});

describe('the dish page and the counts', () => {
  it('carries the gallery with descriptions and credits, leaving out unsafe addresses', () => {
    const catalog = snapshot({
      dishes: [
        dish('bulgogi', {
          photos: [
            { url: '/Menu/bulgogi.svg', alt: '', credit: null },
            { url: 'javascript:alert(1)', alt: 'x', credit: null },
            { url: 'https://cdn.example.com/menu-image/a.webp', alt: 'From above', credit },
          ],
        }),
      ],
    });
    expect(dishFrom(catalog, 'bulgogi', NOW)?.photos).toEqual([
      { url: '/Menu/bulgogi.svg', alt: '', credit: null },
      { url: 'https://cdn.example.com/menu-image/a.webp', alt: 'From above', credit },
    ]);
    expect(dishFrom(catalog, 'mango-sticky-rice', NOW)).toBeNull();
  });

  it('counts dishes on the menu per cuisine', () => {
    expect(cuisineCountsFrom(snapshot())).toEqual({ KOREAN: 1, THAI: 1, VIETNAMESE: 1 });
  });
});

describe('photoCreditsFrom', () => {
  it('lists dishes with credited photos in menu order, with the cover', () => {
    const catalog = snapshot({
      dishes: [
        dish('pho-bo', {
          cuisine: 'VIETNAMESE',
          photos: [{ url: '/Menu/pho.webp', alt: '', credit }],
        }),
        dish('japchae', {
          position: 2048,
          photos: [
            { url: '/Menu/japchae.svg', alt: '', credit: null },
            { url: '/Menu/japchae-2.webp', alt: 'Close', credit },
          ],
        }),
        dish('bulgogi', { position: 1024, photos: [{ url: '/Menu/b.webp', alt: '', credit }] }),
        dish('kimchi', { photos: [{ url: '/Menu/kimchi.svg', alt: '', credit: null }] }),
      ],
    });
    expect(
      photoCreditsFrom(catalog).map((entry) => [entry.slug, entry.coverUrl, entry.photos.length]),
    ).toEqual([
      ['bulgogi', '/Menu/b.webp', 1],
      ['japchae', '/Menu/japchae.svg', 1],
      ['pho-bo', '/Menu/pho.webp', 1],
    ]);
  });
});
