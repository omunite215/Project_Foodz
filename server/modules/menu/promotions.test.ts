import { describe, expect, it } from 'vitest';
import {
  type CatalogSnapshot,
  catalogNow,
  type SnapshotCampaign,
  type SnapshotDish,
} from './catalog';
import { campaignFrom, dishFrom, storefrontPromotions } from './service';

/*
 * What the storefront shows, derived from one snapshot at an instant (F12 §4, §8): the story's
 * fixtures at T = Fri, Dec 4, 2026, 5:30 pm Boston, and at 6:00 pm when the Thai flash starts.
 */

const T = new Date('2026-12-04T22:30:00Z');
const SIX_PM = new Date('2026-12-04T23:00:00Z');

const dish = (id: string, title: string, over: Partial<SnapshotDish> = {}): SnapshotDish => ({
  id,
  slug: title.toLowerCase().replaceAll(' ', '-'),
  title,
  cuisine: 'KOREAN',
  priceCents: 1299,
  images: [],
  ratingAvg: 4.5,
  ratingCount: 10,
  isSpecial: false,
  isAvailable: true,
  description: '',
  flavors: [],
  prepMinutes: 15,
  soldCount: 1,
  photos: [],
  tags: [],
  position: 1024,
  soldOutAt: null,
  ...over,
});

const coupon = (code: string, over: Partial<NonNullable<SnapshotCampaign['coupon']>> = {}) => ({
  id: `coupon-${code}`,
  code,
  description: `${code} words`,
  type: 'FIXED' as const,
  value: 500,
  minSubtotalCents: 0,
  maxDiscountCents: null,
  cuisines: [],
  isActive: true,
  startsAt: '2026-11-01T00:00:00.000Z',
  endsAt: null,
  usageLimit: null,
  usedCount: 0,
  firstOrderOnly: false,
  ...over,
});

const campaign = (id: string, over: Partial<SnapshotCampaign> = {}): SnapshotCampaign => ({
  id,
  placement: 'HOME_CAROUSEL',
  title: id,
  subtitle: null,
  picture: null,
  cta: null,
  startsAt: '2026-12-01T00:00:00.000Z',
  endsAt: '2027-01-03T22:30:00.000Z',
  priority: 1024,
  dishIds: [],
  coupon: null,
  ...over,
});

const snapshot = (campaigns: SnapshotCampaign[], dishes: SnapshotDish[] = []): CatalogSnapshot => ({
  readAt: T.toISOString(),
  clockOffsetMs: 0,
  settings: {
    storeName: 'Foodz',
    addressText: '',
    contactPhone: '',
    contactEmail: '',
    footerLinks: [],
    timezone: 'America/New_York',
    openingHours: {},
    deliveryRadiusKm: 5,
    baseDeliveryFeeCents: 199,
    perKmFeeCents: 50,
  },
  dishes,
  bestSellerIds: [],
  campaigns,
  addresses: {},
  hiddenDishes: [],
});

const freeDelivery = campaign('free-delivery', {
  placement: 'ANNOUNCEMENT_BAR',
  coupon: coupon('FREEDELIVERY', { type: 'FREE_DELIVERY', value: 0 }),
});
const flash = campaign('thai-flash', {
  placement: 'ANNOUNCEMENT_BAR',
  priority: 2048,
  startsAt: '2026-12-04T23:00:00.000Z',
  endsAt: '2026-12-05T02:00:00.000Z',
  coupon: coupon('THAI20', {
    startsAt: '2026-12-04T23:00:00.000Z',
    endsAt: '2026-12-05T02:00:00.000Z',
  }),
});

describe('the announcement bar', () => {
  it('shows the free-delivery bar at 5:30 pm and the flash from 6:00 pm to 9:00 pm', () => {
    const catalog = snapshot([freeDelivery, flash]);
    expect(storefrontPromotions(catalog, T).bar?.id).toBe('free-delivery');
    expect(storefrontPromotions(catalog, SIX_PM).bar?.id).toBe('thai-flash');
    expect(storefrontPromotions(catalog, new Date('2026-12-05T02:00:00Z')).bar?.id).toBe(
      'free-delivery',
    );
  });

  it('leaves no bar once the visitor closed the one that shows, without falling back', () => {
    const catalog = snapshot([freeDelivery, flash]);
    expect(storefrontPromotions(catalog, SIX_PM, ['thai-flash']).bar).toBeNull();
  });
});

describe('Home', () => {
  it('counts down to the code’s end when it comes first, and is gone after it', () => {
    const kbbq = campaign('kbbq', {
      dishIds: ['bulgogi'],
      coupon: coupon('KBBQ5', { endsAt: '2026-12-07T02:00:00.000Z' }),
    });
    const catalog = snapshot([kbbq], [dish('bulgogi', 'Bulgogi')]);
    const [banner] = storefrontPromotions(catalog, T).home;
    expect(banner?.endsAt).toBe('2026-12-07T02:00:00.000Z');
    expect(banner?.coupon?.firstOrderOnly).toBe(false);
    expect(dishFrom(catalog, 'bulgogi', T)?.offer?.endsAt).toBe('2026-12-07T02:00:00.000Z');
    expect(storefrontPromotions(catalog, new Date('2026-12-07T02:00:00Z')).home).toEqual([]);
    expect(dishFrom(catalog, 'bulgogi', new Date('2026-12-07T02:00:00Z'))?.offer).toBeNull();
  });

  it('shows at most 5 slides, highest first, and leaves out a used-up code', () => {
    const slides = Array.from({ length: 6 }, (_, n) =>
      campaign(`slide-${n}`, { priority: (6 - n) * 1024 }),
    );
    const usedUp = campaign('first100', {
      priority: 99_999,
      coupon: coupon('FIRST100', { usageLimit: 100, usedCount: 100 }),
    });
    const home = storefrontPromotions(snapshot([...slides, usedUp]), T).home;
    expect(home.map((b) => b.id)).toEqual(['slide-0', 'slide-1', 'slide-2', 'slide-3', 'slide-4']);
  });
});

describe('the top of the menu', () => {
  it('skips a campaign with nothing to order and shows the next one', () => {
    const soup = campaign('soup', {
      placement: 'MENU_TOP',
      priority: 4096,
      dishIds: ['kimchi-jjigae'],
    });
    const specials = campaign('specials', { placement: 'MENU_TOP', dishIds: ['gimbap', 'kimchi'] });
    const catalog = snapshot(
      [soup, specials],
      [
        dish('kimchi-jjigae', 'Kimchi Jjigae', { isAvailable: false }),
        dish('gimbap', 'Gimbap'),
        dish('kimchi', 'Kimchi', { isAvailable: false }),
      ],
    );
    const top = storefrontPromotions(catalog, T).menuTop;
    expect(top?.id).toBe('specials');
    expect(top?.dishes.map((d) => d.id)).toEqual(['gimbap']);
  });
});

describe('the dish page’s campaign', () => {
  it('names a running campaign by id, and nothing once its code is off', () => {
    const kbbq = campaign('kbbq', { coupon: coupon('KBBQ5') });
    expect(campaignFrom(snapshot([kbbq]), 'kbbq', T)?.coupon?.code).toBe('KBBQ5');
    const off = campaign('kbbq', { coupon: coupon('KBBQ5', { isActive: false }) });
    expect(campaignFrom(snapshot([off]), 'kbbq', T)).toBeNull();
    expect(campaignFrom(snapshot([kbbq]), 'kbbq', new Date('2027-01-04T00:00:00Z'))).toBeNull();
  });
});

describe('the database’s clock on a cached snapshot', () => {
  it('is this server’s clock moved by the offset read with the rows', () => {
    const ahead = { ...snapshot([]), clockOffsetMs: 1_500 };
    expect(catalogNow(ahead, T).getTime()).toBe(T.getTime() + 1_500);
    const behind = { ...snapshot([]), clockOffsetMs: -2_000 };
    expect(catalogNow(behind, T).getTime()).toBe(T.getTime() - 2_000);
  });

  it('runs a campaign the database just started while this server’s clock is 2 s behind', () => {
    const started = campaign('started', { startsAt: T.toISOString() });
    const catalog = { ...snapshot([started]), clockOffsetMs: 2_000 };
    const appNow = new Date(T.getTime() - 1_500);
    expect(campaignFrom(catalog, 'started', appNow)).toBeNull();
    expect(campaignFrom(catalog, 'started', catalogNow(catalog, appNow))?.id).toBe('started');
  });

  it('keeps a campaign the database hasn’t ended while this server’s clock is 2 s ahead', () => {
    const ending = campaign('ending', { endsAt: T.toISOString() });
    const catalog = { ...snapshot([ending]), clockOffsetMs: -2_000 };
    const appNow = new Date(T.getTime() + 1_500);
    expect(campaignFrom(catalog, 'ending', appNow)).toBeNull();
    expect(campaignFrom(catalog, 'ending', catalogNow(catalog, appNow))?.id).toBe('ending');
  });
});
