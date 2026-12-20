import type { Route } from 'next';
import {
  CAMPAIGN_TABS,
  type CampaignsQuery,
  campaignsQueryInput,
  type CampaignTab,
} from '@/server/modules/campaigns/schema';
import {
  type CouponsQuery,
  couponsQueryInput,
  type CouponTab,
} from '@/server/modules/coupons/schema';
import { isSitePath } from '@/lib/navigation';

/*
 * The campaign and coupon lists live in their addresses (F12 design 1.5, 5.2): tab, search,
 * filters, sort, page, and for campaigns the view and the timeline's first week. A reload, Back
 * and a shared link show the same list. Defaults are left out.
 */

export const CAMPAIGNS_PATH: Route = '/admin/campaigns';
export const COUPONS_PATH: Route = '/admin/coupons';

type Search = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const all = (value: string | string[] | undefined) =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
const pageOf = (value: string | string[] | undefined) => {
  const page = Number(first(value));
  return Number.isInteger(page) ? page : undefined;
};

// ------------------------------------------------------------------ campaigns

export type CampaignsView = 'list' | 'timeline';

export interface CampaignsAddress {
  query: CampaignsQuery;
  view: CampaignsView;
  /** The timeline's first day (store date), when not today. */
  from: string | null;
}

/** The address as a list query; unknown values fall back to the defaults. */
export function campaignsAddressFrom(search: Search): CampaignsAddress {
  const pick: Record<string, unknown> = {};
  for (const key of ['tab', 'q', 'placement', 'sort', 'dir'] as const) {
    const value = first(search[key]);
    if (value !== undefined) pick[key] = value;
  }
  const page = pageOf(search.page);
  if (page !== undefined) pick.page = page;
  const from = first(search.from);
  return {
    query: campaignsQueryInput.parse(pick),
    view: first(search.view) === 'timeline' ? 'timeline' : 'list',
    from: from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null,
  };
}

/** The address of a campaign list, with only what differs from the defaults. */
export function campaignsHref(address: CampaignsAddress): Route {
  const { query, view, from } = address;
  const params = new URLSearchParams();
  if (query.tab !== 'live') params.set('tab', query.tab);
  if (query.q) params.set('q', query.q);
  if (query.placement !== 'all') params.set('placement', query.placement);
  if (query.sort) params.set('sort', query.sort);
  if (query.dir) params.set('dir', query.dir);
  if (query.page > 1) params.set('page', String(query.page));
  if (view === 'timeline') params.set('view', 'timeline');
  if (view === 'timeline' && from) params.set('from', from);
  const search = params.toString();
  const href = search ? `${CAMPAIGNS_PATH}?${search}` : CAMPAIGNS_PATH;
  return isSitePath(href) ? href : CAMPAIGNS_PATH;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A staff address built from a server id: anything but a uuid falls back to the list. */
function idHref(base: string, id: string, fallback: Route, query = ''): Route {
  if (!UUID.test(id)) return fallback;
  const href = `${base}/${id}${query}`;
  return isSitePath(href) ? href : fallback;
}

export const campaignHref = (id: string, view: 'campaign' | 'history' = 'campaign'): Route =>
  idHref(CAMPAIGNS_PATH, id, CAMPAIGNS_PATH, view === 'history' ? '?view=history' : '');

type CampaignSort = NonNullable<CampaignsQuery['sort']>;

/** Each tab's own order (design 1.5): the server applies it when the address names none. */
export const CAMPAIGN_DEFAULT_SORT: Record<
  CampaignTab,
  { sort: CampaignSort; dir: 'asc' | 'desc' }
> = {
  live: { sort: 'end', dir: 'asc' },
  scheduled: { sort: 'start', dir: 'asc' },
  paused: { sort: 'edited', dir: 'desc' },
  drafts: { sort: 'edited', dir: 'desc' },
  ended: { sort: 'end', dir: 'desc' },
};

/** The order the list is in now, named or by its tab. */
export function campaignSortOf(query: CampaignsQuery): { sort: CampaignSort; dir: 'asc' | 'desc' } {
  if (!query.sort) return CAMPAIGN_DEFAULT_SORT[query.tab];
  return { sort: query.sort, dir: query.dir ?? 'asc' };
}

/** Another tab: search and placement stay, its own order and page 1. */
export const withCampaignTab = (query: CampaignsQuery, tab: CampaignTab): CampaignsQuery => {
  const { sort: _sort, dir: _dir, ...rest } = query;
  return { ...rest, tab, page: 1 };
};

/** A sort header: the same column flips; another starts soonest (edited: newest) first. */
export function withCampaignSort(query: CampaignsQuery, sort: CampaignSort): CampaignsQuery {
  const now = campaignSortOf(query);
  const dir =
    now.sort === sort ? (now.dir === 'asc' ? 'desc' : 'asc') : sort === 'edited' ? 'desc' : 'asc';
  return { ...query, sort, dir, page: 1 };
}

/** Below lg, one menu (design 1.5); each tab's own order is listed under its name. */
export function campaignSortChoices(tab: CampaignTab) {
  const choices: { key: string; label: string; sort: CampaignSort; dir: 'asc' | 'desc' }[] = [
    { key: 'start-asc', label: 'Starts soonest', sort: 'start', dir: 'asc' },
    { key: 'start-desc', label: 'Starts latest', sort: 'start', dir: 'desc' },
    { key: 'end-asc', label: 'Ends soonest', sort: 'end', dir: 'asc' },
    {
      key: 'end-desc',
      label: tab === 'ended' ? 'Ended most recently' : 'Ends latest',
      sort: 'end',
      dir: 'desc',
    },
    { key: 'edited-desc', label: 'Last edited', sort: 'edited', dir: 'desc' },
  ];
  return choices;
}

export const campaignSortKey = (query: CampaignsQuery) => {
  const { sort, dir } = campaignSortOf(query);
  return `${sort}-${dir}`;
};

export const CAMPAIGN_TAB_LABELS: Record<CampaignTab, string> = {
  live: 'Live',
  scheduled: 'Scheduled',
  paused: 'Paused',
  drafts: 'Drafts',
  ended: 'Ended',
};

/** "Live, 4 campaigns" (the tab's name, design "Names"). */
export const campaignTabName = (tab: CampaignTab, count: number) =>
  `${CAMPAIGN_TAB_LABELS[tab]}, ${count === 1 ? '1 campaign' : `${count} campaigns`}`;

export const CAMPAIGN_TABS_IN_ORDER: readonly CampaignTab[] = CAMPAIGN_TABS;

export const PLACEMENT_FILTERS = [
  'all',
  'bar',
  'home',
  'menu',
] as const satisfies readonly CampaignsQuery['placement'][];

export const PLACEMENT_FILTER_LABELS: Record<CampaignsQuery['placement'], string> = {
  all: 'All placements',
  bar: 'Announcement bar',
  home: 'Home carousel',
  menu: 'Top of the menu',
};

// ------------------------------------------------------------------ coupons

/** The address as a coupon list query; unknown values fall back to the defaults. */
export function couponsQueryFrom(search: Search): CouponsQuery {
  const pick: Record<string, unknown> = {};
  for (const key of ['tab', 'q', 'sort'] as const) {
    const value = first(search[key]);
    if (value !== undefined) pick[key] = value;
  }
  const type = all(search.type);
  if (type.length) pick.type = type;
  const cuisine = all(search.cuisine);
  if (cuisine.length) pick.cuisine = cuisine;
  if (first(search.first) === '1') pick.first = true;
  if (first(search.campaign) === '1') pick.campaign = true;
  const page = pageOf(search.page);
  if (page !== undefined) pick.page = page;
  return couponsQueryInput.parse(pick);
}

export function couponsHref(query: CouponsQuery): Route {
  const params = new URLSearchParams();
  if (query.tab !== 'on') params.set('tab', query.tab);
  if (query.q) params.set('q', query.q);
  if (query.tab !== 'credit') {
    for (const type of query.type) params.append('type', type);
    for (const cuisine of query.cuisine) params.append('cuisine', cuisine);
    if (query.first) params.set('first', '1');
    if (query.campaign) params.set('campaign', '1');
    if (query.sort !== 'created') params.set('sort', query.sort);
  }
  if (query.page > 1) params.set('page', String(query.page));
  const search = params.toString();
  const href = search ? `${COUPONS_PATH}?${search}` : COUPONS_PATH;
  return isSitePath(href) ? href : COUPONS_PATH;
}

export type CouponView = 'details' | 'uses' | 'history';

export const couponHref = (id: string, view: CouponView = 'details'): Route =>
  idHref(COUPONS_PATH, id, COUPONS_PATH, view === 'details' ? '' : `?view=${view}`);

/** "Duplicate": a new coupon with this one's terms (design 6.1). */
export function newCouponHref(fromId?: string): Route {
  const href =
    fromId && UUID.test(fromId) ? `${COUPONS_PATH}/new?from=${fromId}` : `${COUPONS_PATH}/new`;
  return isSitePath(href) ? href : COUPONS_PATH;
}

export const withCouponTab = (query: CouponsQuery, tab: CouponTab): CouponsQuery => ({
  ...query,
  tab,
  page: 1,
});

export type CouponFilterPatch = Partial<
  Pick<CouponsQuery, 'q' | 'type' | 'cuisine' | 'first' | 'campaign' | 'sort'>
>;

export const withCouponFilters = (query: CouponsQuery, patch: CouponFilterPatch): CouponsQuery => ({
  ...query,
  ...patch,
  page: 1,
});

export const NO_COUPON_FILTERS = {
  type: [],
  cuisine: [],
  first: false,
  campaign: false,
} satisfies CouponFilterPatch;

export const couponFilterCount = (query: CouponsQuery) =>
  query.type.length + query.cuisine.length + (query.first ? 1 : 0) + (query.campaign ? 1 : 0);

export const COUPON_TAB_LABELS: Record<CouponTab, string> = {
  on: 'On',
  scheduled: 'Scheduled',
  off: 'Off',
  ended: 'Ended',
  credit: 'Store credit',
};

/** "On, 5 coupons" · "Store credit, 3 credits". */
export function couponTabName(tab: CouponTab, count: number) {
  const noun = tab === 'credit' ? 'credit' : 'coupon';
  return `${COUPON_TAB_LABELS[tab]}, ${count === 1 ? `1 ${noun}` : `${count} ${noun}s`}`;
}

export const COUPON_SORT_LABELS: Record<CouponsQuery['sort'], string> = {
  created: 'Newest first',
  uses: 'Most uses',
  end: 'Ends soonest',
};

export const COUPON_TYPE_LABELS: Record<CouponsQuery['type'][number], string> = {
  percent: '% off',
  amount: '$ off',
  freeDelivery: 'Free delivery',
};

export const COUPON_CUISINE_LABELS: Record<CouponsQuery['cuisine'][number], string> = {
  every: 'Every dish',
  KOREAN: 'Korean',
  THAI: 'Thai',
  VIETNAMESE: 'Vietnamese',
};

/** The active filters as removable chips (F11's look). */
export function couponFilterChips(query: CouponsQuery) {
  const chips: { key: string; label: string; without: CouponFilterPatch }[] = [];
  for (const type of query.type) {
    chips.push({
      key: `type-${type}`,
      label: COUPON_TYPE_LABELS[type],
      without: { type: query.type.filter((item) => item !== type) },
    });
  }
  for (const cuisine of query.cuisine) {
    chips.push({
      key: `cuisine-${cuisine}`,
      label: COUPON_CUISINE_LABELS[cuisine],
      without: { cuisine: query.cuisine.filter((item) => item !== cuisine) },
    });
  }
  if (query.first)
    chips.push({ key: 'first', label: 'First order only', without: { first: false } });
  if (query.campaign) {
    chips.push({ key: 'campaign', label: 'Shown by a campaign', without: { campaign: false } });
  }
  return chips;
}
