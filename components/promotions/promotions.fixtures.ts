import type {
  CampaignActions,
  CampaignRow,
  CampaignsPage,
  CampaignView,
  PlacementsNow,
  Timeline,
} from '@/server/modules/campaigns/schema';
import type {
  CouponActions,
  CouponRow,
  CouponsPage,
  PickableCoupon,
  StoreCreditPage,
} from '@/server/modules/coupons/schema';
import type { CampaignBanner, OpeningHours } from '@/server/modules/menu/schema';
import { campaignsAddressFrom, couponsQueryFrom } from '@/lib/admin/promotions-url';
import type { BuilderDish } from './dish-sheet';

/*
 * F12's story fixtures at the story's T: Fri, Dec 4, 2026, 5:30 pm in Boston (22:30 UTC).
 */

export const TZ = 'America/New_York';
export const T = '2026-12-04T22:30:00.000Z';

const LIVE_ACTIONS: CampaignActions = {
  pause: true,
  resume: false,
  endNow: true,
  duplicate: true,
  deleteDraft: false,
  readOnly: false,
};

function campaign(over: Partial<CampaignRow> & Pick<CampaignRow, 'id' | 'title'>): CampaignRow {
  return {
    placement: 'HOME_CAROUSEL',
    placementWords: 'Home carousel',
    status: 'live',
    statusWords: 'ends in 30 days',
    statusSpoken: 'Live, ends in 30 days',
    showing: { kind: 'shown', reason: null, words: 'On the site', spoken: 'On the site' },
    partHidden: [],
    code: null,
    dishCount: 0,
    startsAt: '2026-12-03T22:30:00.000Z',
    endsAt: '2027-01-03T22:30:00.000Z',
    effectiveEndsAt: '2027-01-03T22:30:00.000Z',
    pausedBy: null,
    pausedAt: null,
    endedEarly: null,
    editedBy: 'Taylor Brooks',
    editedAt: '2026-12-04T22:12:00.000Z',
    version: 3,
    scheduleVersion: 1,
    actions: LIVE_ACTIONS,
    undo: null,
    ...over,
  };
}

export const CAMPAIGN_ROWS: CampaignRow[] = [
  campaign({
    id: '0196a1b2-0000-7000-8000-000000000101',
    title: 'Korean BBQ weekend',
    code: 'KBBQ5',
    dishCount: 4,
  }),
  campaign({
    id: '0196a1b2-0000-7000-8000-000000000102',
    title: 'First 100 orders',
    code: 'FIRST100',
    statusWords: 'ends in 5 days',
    statusSpoken: 'Live, ends in 5 days',
    showing: {
      kind: 'hidden',
      reason: 'code-used-up',
      words: 'FIRST100 has run out (100 of 100 used).',
      spoken: 'Hidden: FIRST100 has run out (100 of 100 used).',
    },
  }),
  campaign({
    id: '0196a1b2-0000-7000-8000-000000000103',
    title: 'Free delivery on orders over $30',
    placement: 'ANNOUNCEMENT_BAR',
    placementWords: 'Announcement bar',
    code: 'FREEDELIVERY',
    editedBy: 'the seed',
    showing: {
      kind: 'outranked',
      reason: 'first-wins',
      words: 'Thai Friday flash comes first until 9:00 pm.',
      spoken: 'Not showing: Thai Friday flash comes first until 9:00 pm.',
    },
    undo: {
      eventId: '0196a1b2-0000-7000-8000-0000000001ff',
      until: '2099-01-01T00:00:00.000Z',
      step: 'pause',
    },
  }),
];

export const CAMPAIGNS_PAGE: CampaignsPage = {
  serverNow: T,
  // Parsed as the list parses its address, so the list reads this page instead of asking.
  query: campaignsAddressFrom({}).query,
  rows: CAMPAIGN_ROWS,
  total: 3,
  page: 1,
  pageCount: 1,
  pageSize: 50,
  counts: { live: 3, scheduled: 1, paused: 1, drafts: 1, ended: 1 },
  captionWords: 'Live campaigns, ending soonest first, 3 campaigns',
  countWords: '3 campaigns',
};

export const EMPTY_CAMPAIGNS: CampaignsPage = {
  ...CAMPAIGNS_PAGE,
  query: campaignsAddressFrom({ tab: 'paused' }).query,
  rows: [],
  total: 0,
  counts: { live: 3, scheduled: 1, paused: 0, drafts: 1, ended: 1 },
  captionWords: 'Paused campaigns, last edited first, No campaigns',
  countWords: 'No campaigns',
};

/** A search that matches nothing on the Live tab. */
export const NO_MATCH_CAMPAIGNS: CampaignsPage = {
  ...CAMPAIGNS_PAGE,
  query: campaignsAddressFrom({ q: 'zz' }).query,
  rows: [],
  total: 0,
  captionWords: 'Live campaigns, ending soonest first, No campaigns',
  countWords: 'No campaigns',
};

export const NOW: PlacementsNow = {
  serverNow: T,
  atWords: 'What a visitor gets at 5:30 pm.',
  cards: [
    {
      placement: 'ANNOUNCEMENT_BAR',
      nameWords: 'Announcement bar',
      limitWords: 'One at a time',
      shown: [
        {
          id: '0196a1b2-0000-7000-8000-000000000103',
          title: 'Free delivery on orders over $30',
          metaWords: 'FREEDELIVERY · until Sun, Jan 3, 2027, 5:30 pm',
        },
      ],
      countWords: null,
      lines: [
        {
          kind: 'next',
          campaignId: '0196a1b2-0000-7000-8000-000000000104',
          words: 'Next: Thai Friday flash · today 6:00 pm to 9:00 pm, first in the bar',
          title: null,
        },
      ],
      nothingWords: null,
    },
    {
      placement: 'HOME_CAROUSEL',
      nameWords: 'Home carousel',
      limitWords: 'Up to 5 slides',
      shown: [
        {
          id: '0196a1b2-0000-7000-8000-000000000101',
          title: 'Korean BBQ weekend',
          metaWords: 'KBBQ5 · until Sun, Jan 3, 2027',
        },
      ],
      countWords: '1 slide',
      lines: [
        {
          kind: 'hidden',
          campaignId: '0196a1b2-0000-7000-8000-000000000102',
          words: 'First 100 orders · Hidden: FIRST100 has run out (100 of 100 used).',
          title: 'First 100 orders',
        },
      ],
      nothingWords: null,
    },
    {
      placement: 'MENU_TOP',
      nameWords: 'Top of the menu',
      limitWords: 'One at a time',
      shown: [],
      countWords: null,
      lines: [],
      nothingWords: 'Nothing shows here now.',
    },
  ],
};

export const TIMELINE: Timeline = {
  serverNow: T,
  // The server's window: 14 hours before the first date's UTC midnight, 8 weeks long.
  from: '2026-12-03T10:00:00.000Z',
  to: '2027-01-28T10:00:00.000Z',
  rangeWords: 'Fri, Dec 4, 2026 to Fri, Jan 29, 2027',
  earlierAllowed: false,
  clockChanges: [],
  lanes: [
    {
      placement: 'ANNOUNCEMENT_BAR',
      nameWords: 'Announcement bar',
      limitWords: 'One at a time',
      emptyWords: null,
      bars: [
        {
          id: '0196a1b2-0000-7000-8000-000000000104',
          title: 'Thai Friday flash',
          status: 'scheduled',
          startsAt: '2026-12-04T23:00:00.000Z',
          endsAt: '2026-12-05T02:00:00.000Z',
          spans: [],
          labelWords: 'Thai Friday flash · Scheduled',
          tooltipWords:
            'Thai Friday flash · Fri, Dec 4, 6:00 pm to 9:00 pm · Scheduled, shows first',
          listWords:
            'Announcement bar: Thai Friday flash, Fri, Dec 4, 6:00 pm to 9:00 pm, shows first',
          listLineWords: 'shows first',
          clockChangeWords: null,
        },
        {
          id: '0196a1b2-0000-7000-8000-000000000103',
          title: 'Free delivery on orders over $30',
          status: 'live',
          startsAt: '2026-12-01T05:00:00.000Z',
          endsAt: '2027-01-03T22:30:00.000Z',
          spans: [],
          labelWords: 'Free delivery on orders over $30 · Live',
          tooltipWords:
            'Free delivery on orders over $30 · Tue, Dec 1, 12:00 am to Sun, Jan 3, 2027, 5:30 pm · Live',
          listWords: 'Announcement bar: Free delivery on orders over $30',
          listLineWords: 'comes second until 9:00 pm',
          clockChangeWords: null,
        },
      ],
    },
    {
      placement: 'HOME_CAROUSEL',
      nameWords: 'Home carousel',
      limitWords: 'Up to 5 slides',
      emptyWords: null,
      bars: [
        {
          id: '0196a1b2-0000-7000-8000-000000000101',
          title: 'Korean BBQ weekend',
          status: 'live',
          startsAt: '2026-12-03T22:30:00.000Z',
          endsAt: '2027-01-03T22:30:00.000Z',
          spans: [],
          labelWords: 'Korean BBQ weekend · Live',
          tooltipWords:
            'Korean BBQ weekend · Thu, Dec 3, 5:30 pm to Sun, Jan 3, 2027, 5:30 pm · Live',
          listWords: 'Home carousel: Korean BBQ weekend',
          listLineWords: 'shows first',
          clockChangeWords: null,
        },
      ],
    },
    {
      placement: 'MENU_TOP',
      nameWords: 'Top of the menu',
      limitWords: 'One at a time',
      emptyWords: 'Nothing scheduled here in these 8 weeks.',
      bars: [],
    },
  ],
};

const COUPON_ACTIONS: CouponActions = {
  switchOff: true,
  switchOn: false,
  duplicate: true,
  delete: false,
  readOnly: false,
};

function coupon(over: Partial<CouponRow> & Pick<CouponRow, 'id' | 'code'>): CouponRow {
  return {
    description: null,
    givesWords: '$5 off Korean dishes',
    minimumWords: 'Orders over $25 of Korean dishes',
    whoWords: 'Everyone',
    firstOrderOnly: false,
    usedCount: 4,
    onHold: 0,
    usageLimit: null,
    usesWords: '4 · no limit',
    usesSpoken: '4 used, no limit',
    status: 'on',
    statusWords: 'ends Sun, Jan 3, 2027',
    statusSpoken: 'On, ends Sunday, January 3, 2027',
    startsAt: '2026-12-03T22:30:00.000Z',
    endsAt: '2027-01-03T22:30:00.000Z',
    campaigns: [],
    version: 1,
    actions: COUPON_ACTIONS,
    undo: null,
    ...over,
  };
}

export const COUPON_ROWS: CouponRow[] = [
  coupon({
    id: '0196a1b2-0000-7000-8000-000000000301',
    code: 'KBBQ5',
    description: '$5 off Korean dishes over $25',
    campaigns: [
      {
        id: '0196a1b2-0000-7000-8000-000000000101',
        title: 'Korean BBQ weekend',
        placementWords: 'Home',
        statusWords: 'Home · live',
      },
    ],
  }),
  coupon({
    id: '0196a1b2-0000-7000-8000-000000000302',
    code: 'FIRSTBITE',
    description: '$8 off your first order over $25',
    givesWords: '$8 off',
    minimumWords: 'Orders over $25',
    whoWords: 'First order only',
    firstOrderOnly: true,
    usedCount: 0,
    usageLimit: 500,
    usesWords: '0 of 500',
    usesSpoken: '0 of 500 used',
    statusWords: 'no end',
    statusSpoken: 'On, no end',
    endsAt: null,
  }),
  coupon({
    id: '0196a1b2-0000-7000-8000-000000000303',
    code: 'THAI20',
    description: '20% off Thai dishes, up to $8',
    givesWords: '20% off Thai dishes, up to $8',
    minimumWords: 'Every order',
    whoWords: '1 per customer',
    status: 'off',
    statusWords: 'since 6:05 pm · Foodz Admin',
    statusSpoken: 'Off since 6:05 pm, by Foodz Admin',
    actions: { ...COUPON_ACTIONS, switchOff: false, switchOn: true },
    undo: { eventId: '0196a1b2-0000-7000-8000-0000000003ff', until: '2099-01-01T00:00:00.000Z' },
  }),
];

export const COUPONS_PAGE: CouponsPage = {
  serverNow: T,
  query: couponsQueryFrom({}),
  rows: COUPON_ROWS,
  total: 3,
  page: 1,
  pageCount: 1,
  pageSize: 50,
  counts: { on: 2, scheduled: 1, off: 1, ended: 2, credit: 3 },
  captionWords: 'Coupons that are on, newest first, 3 coupons',
  countWords: '3 coupons',
  credit: null,
};

/** Thai Friday flash as the bar's part. */
export const FLASH_BANNER: CampaignBanner = {
  id: '0196a1b2-0000-7000-8000-000000000104',
  placement: 'ANNOUNCEMENT_BAR',
  title: 'Thai Friday flash',
  subtitle: '20% off Thai dishes until 9 pm with code THAI20',
  image: null,
  picture: null,
  cta: null,
  startsAt: '2026-12-04T23:00:00.000Z',
  endsAt: '2026-12-05T02:00:00.000Z',
  coupon: {
    code: 'THAI20',
    description: '20% off Thai dishes, up to $8',
    type: 'PERCENT',
    percentOff: 20,
    amountOffCents: null,
    minSubtotalCents: 0,
    maxDiscountCents: 800,
    cuisines: ['THAI'],
    endsAt: '2026-12-05T02:00:00.000Z',
  },
  dishes: [],
};

/** The Store credit tab: three credits, last fours only (design 5.7). */
export const CREDIT_PAGE: CouponsPage = {
  ...COUPONS_PAGE,
  query: couponsQueryFrom({ tab: 'credit' }),
  rows: [],
  total: 3,
  captionWords: 'Store credit, newest first, 3 credits',
  countWords: '3 credits',
  credit: {
    summaryWords: 'Available: $16.00 across 2 customers · expiring in the next 30 days: $0.00',
    demoWords: null,
    total: 3,
    page: 1,
    pageCount: 1,
    rows: [
      {
        couponId: '0196a1b2-0000-7000-8000-000000000401',
        customer: {
          userId: '0196a1b2-0000-7000-8000-000000000501',
          name: 'Priya Shah',
          masked: false,
        },
        cents: 800,
        status: 'available',
        statusWords: 'Available',
        source: {
          orderId: null,
          orderNumber: null,
          caseId: '0196a1b2-0000-7000-8000-000000000601',
          caseNumber: 512,
        },
        parentWords: null,
        expiresAt: '2027-12-01T10:00:00.000Z',
        expiresWords: 'Dec 1, 2027',
        last4Words: '•••• 2XK9',
        last4Spoken: 'Code ending 2 X K 9',
        caseLink: { caseId: '0196a1b2-0000-7000-8000-000000000601', words: 'Open case 512' },
      },
      {
        couponId: '0196a1b2-0000-7000-8000-000000000402',
        customer: {
          userId: '0196a1b2-0000-7000-8000-000000000502',
          name: 'Mila Novak',
          masked: false,
        },
        cents: 800,
        status: 'on-hold',
        statusWords: 'On hold for order 1061',
        source: {
          orderId: '0196a1b2-0000-7000-8000-000000000701',
          orderNumber: '1047',
          caseId: null,
          caseNumber: null,
        },
        parentWords: null,
        expiresAt: '2027-11-13T10:00:00.000Z',
        expiresWords: 'Nov 13, 2027',
        last4Words: '•••• E579',
        last4Spoken: 'Code ending E 5 7 9',
        caseLink: null,
      },
      {
        couponId: '0196a1b2-0000-7000-8000-000000000403',
        customer: {
          userId: '0196a1b2-0000-7000-8000-000000000503',
          name: 'Hana Kim',
          masked: false,
        },
        cents: 500,
        status: 'expired',
        statusWords: 'Expired Nov 19',
        source: {
          orderId: null,
          orderNumber: null,
          caseId: '0196a1b2-0000-7000-8000-000000000602',
          caseNumber: 498,
        },
        parentWords: 'left from a $8.00 credit',
        expiresAt: '2026-11-19T10:00:00.000Z',
        expiresWords: 'Nov 19, 2026',
        last4Words: '•••• 5USD',
        last4Spoken: 'Code ending 5 U S D',
        caseLink: null,
      },
    ],
  } satisfies StoreCreditPage,
};

// ------------------------------------------------------------------ the builder

/** Open 11 am to 11 pm, closed on Mondays ("Foodz is closed on Mon, Dec 7."). */
export const OPENING_HOURS: OpeningHours = {
  mon: null,
  tue: { open: '11:00', close: '23:00' },
  wed: { open: '11:00', close: '23:00' },
  thu: { open: '11:00', close: '23:00' },
  fri: { open: '11:00', close: '23:00' },
  sat: { open: '11:00', close: '23:00' },
  sun: { open: '11:00', close: '23:00' },
};

const dish = (n: string, title: string, priceCents: number, isAvailable = true): BuilderDish => ({
  id: `0196a1b2-0000-7000-8000-0000000008${n}`,
  slug: title.toLowerCase().replaceAll(' ', '-'),
  title,
  cuisine: 'KOREAN',
  priceCents,
  image: null,
  isAvailable,
});

export const DISHES: BuilderDish[] = [
  dish('01', 'Bulgogi', 1699),
  dish('02', 'Bibimbap', 1499),
  dish('03', 'Korean BBQ', 2499),
  dish('04', 'Gimbap', 999),
  dish('05', 'Kimchi', 599, false),
];

export const PICKABLE_COUPONS: PickableCoupon[] = [
  {
    id: '0196a1b2-0000-7000-8000-000000000301',
    code: 'KBBQ5',
    optionWords: 'KBBQ5 · $5 off Korean dishes over $25 · until Sun, Jan 3, 2027',
    whatWords: '$5 off Korean dishes',
    whoWords: 'Everyone',
    datesWords: 'Thu, Dec 3, 2026, 5:30 pm to Sun, Jan 3, 2027, 5:30 pm',
    status: 'on',
    statusWords: 'On',
    startsAt: '2026-12-03T22:30:00.000Z',
    endsAt: '2027-01-03T22:30:00.000Z',
  },
  {
    id: '0196a1b2-0000-7000-8000-000000000304',
    code: 'FREEDELIVERY',
    optionWords: 'FREEDELIVERY · Free delivery on orders over $30 · no end',
    whatWords: 'Free delivery',
    whoWords: 'Everyone',
    datesWords: 'From Tue, Dec 1, 2026 · no end',
    status: 'on',
    statusWords: 'On',
    startsAt: '2026-12-01T05:00:00.000Z',
    endsAt: null,
  },
];

/** Korean BBQ weekend, live, as the demo admin reads it: every field drawn, nothing can change. */
export const KBBQ_VIEW: CampaignView = {
  serverNow: T,
  id: '0196a1b2-0000-7000-8000-000000000101',
  placement: 'HOME_CAROUSEL',
  placementWords: 'Home carousel',
  status: 'live',
  statusWords: 'ends in 30 days · Sun, Jan 3, 2027, 5:30 pm',
  statusSpoken: 'Live, ends in 30 days, Sun, Jan 3, 2027, 5:30 pm',
  showing: { kind: 'shown', reason: null, words: 'On the site', spoken: 'On the site' },
  partHidden: [],
  content: {
    title: 'Korean BBQ weekend',
    subtitle: '$5 off Korean dishes over $25 with code KBBQ5',
    couponId: '0196a1b2-0000-7000-8000-000000000301',
    dishIds: DISHES.slice(0, 4).map((item) => item.id),
    picture: null,
    button: {
      label: 'Order now',
      href: '/menu?cuisine=korean',
      link: { kind: 'menuTab', cuisine: 'KOREAN' },
      problemWords: null,
    },
  },
  schedule: {
    start: { date: '2026-12-03', time: '17:30', fold: null, abbr: 'EST' },
    end: { date: '2027-01-03', time: '17:30', fold: null, abbr: 'EST' },
    startsAt: '2026-12-03T22:30:00.000Z',
    endsAt: '2027-01-03T22:30:00.000Z',
    effectiveEndsAt: '2027-01-03T22:30:00.000Z',
    summaryWords: 'Thu, Dec 3, 2026, 5:30 pm → Sun, Jan 3, 2027, 5:30 pm · runs 31 days',
    startLocked: true,
    startLockedWords: "It started Thu, Dec 3, 2026, 5:30 pm, so the start can't change.",
  },
  priority: 0,
  version: 3,
  scheduleVersion: 1,
  publishedAt: '2026-12-02T22:30:00.000Z',
  firstLiveAt: '2026-12-03T22:30:00.000Z',
  versionLineWords: 'v3 · edited by Taylor Brooks at 5:12 pm',
  lastChangeWords: 'Edited by Taylor Brooks at 5:12 pm',
  timeZone: TZ,
  openingHours: OPENING_HOURS,
  save: 'save-live',
  actions: { ...LIVE_ACTIONS, readOnly: true },
  readOnlyWords: 'Read-only in the demo',
  undo: null,
};
