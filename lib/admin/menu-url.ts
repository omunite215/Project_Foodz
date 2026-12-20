import type { Route } from 'next';
import type { Cuisine } from '@/server/db/enums';
import {
  DISH_LIMITS,
  type DishesQuery,
  dishesQueryInput,
  type DishFix,
  type DishSort,
  type DishTab,
  type DishTag,
} from '@/server/modules/dishes/schema';
import { isSitePath } from '@/lib/navigation';

/*
 * The menu list lives in its address (F12.5 design 1.5, A122.3): tab, search, category, Special,
 * tags, what needs fixing, sort, direction and page. A reload, Back and a shared link show the
 * same list. Values are lowercase in the address ("cuisine=korean", "tags=vegan,spicy"); defaults
 * are left out, and anything unknown falls back to its default.
 */

export const MENU_PATH = '/admin/menu' as Route;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NEW_DISH_PATH = '/admin/menu/new' as Route;

type Search = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

const CUISINES: readonly Cuisine[] = ['KOREAN', 'THAI', 'VIETNAMESE'];
const TAGS: readonly DishTag[] = ['VEGETARIAN', 'VEGAN', 'SPICY'];

const cuisineOf = (value: string | undefined): Cuisine | null =>
  CUISINES.find((cuisine) => cuisine.toLowerCase() === value?.toLowerCase()) ?? null;

function tagsOf(value: string | string[] | undefined): DishTag[] {
  const parts = (Array.isArray(value) ? value : [value ?? ''])
    .flatMap((part) => part.split(','))
    .map((part) => part.trim().toLowerCase());
  const asked = new Set(parts);
  return TAGS.filter((tag) => asked.has(tag.toLowerCase()));
}

/** The address as a list query; unknown values fall back to the defaults. */
export function menuQueryFrom(search: Search): DishesQuery {
  const pick: Record<string, unknown> = {};
  for (const key of ['tab', 'fix', 'sort', 'dir'] as const) {
    const value = first(search[key]);
    if (value !== undefined) pick[key] = value;
  }
  const q = first(search.q);
  if (q) pick.q = q.slice(0, 200);
  pick.cuisine = cuisineOf(first(search.cuisine));
  pick.special = first(search.special) === '1';
  pick.tags = tagsOf(search.tags);
  const page = Number(first(search.page));
  if (Number.isInteger(page)) pick.page = page;
  return dishesQueryInput.parse(pick);
}

/** The address of a menu list, with only what differs from the defaults. */
export function menuHref(query: DishesQuery): Route {
  const params = new URLSearchParams();
  if (query.tab !== 'on') params.set('tab', query.tab);
  if (query.q) params.set('q', query.q);
  if (query.cuisine) params.set('cuisine', query.cuisine.toLowerCase());
  if (query.special) params.set('special', '1');
  if (query.tags.length > 0)
    params.set('tags', query.tags.map((tag) => tag.toLowerCase()).join(','));
  if (query.fix) params.set('fix', query.fix);
  if (query.sort) params.set('sort', query.sort);
  if (query.dir !== 'asc') params.set('dir', query.dir);
  if (query.page > 1) params.set('page', String(query.page));
  const search = params.toString();
  const href = search ? `${MENU_PATH}?${search}` : MENU_PATH;
  return isSitePath(href) ? href : MENU_PATH;
}

/** Another tab: back to page 1, the sort that tab starts with. */
export const withMenuTab = (query: DishesQuery, tab: DishTab): DishesQuery => ({
  ...query,
  tab,
  sort: undefined,
  dir: 'asc',
  page: 1,
});

/** Any filter change goes back to page 1. */
export const withMenuFilter = (query: DishesQuery, patch: Partial<DishesQuery>): DishesQuery => ({
  ...query,
  ...patch,
  page: 1,
});

/** No search and no filters: the tab as it is. */
export const clearedMenuFilters = (query: DishesQuery): DishesQuery => ({
  ...query,
  q: '',
  cuisine: null,
  special: false,
  tags: [],
  fix: null,
  page: 1,
});

export const hasMenuFilters = (query: DishesQuery) =>
  query.cuisine !== null || query.special || query.tags.length > 0 || query.fix !== null;

// ------------------------------------------------------------------ sort

export interface MenuSortChoice {
  key: string;
  label: string;
  sort: DishSort;
  dir: 'asc' | 'desc';
}

const SORT_CHOICES: readonly MenuSortChoice[] = [
  { key: 'menu', label: 'Menu order', sort: 'menu', dir: 'asc' },
  { key: 'name-asc', label: 'Name, A to Z', sort: 'name', dir: 'asc' },
  { key: 'name-desc', label: 'Name, Z to A', sort: 'name', dir: 'desc' },
  { key: 'price-asc', label: 'Price, low to high', sort: 'price', dir: 'asc' },
  { key: 'price-desc', label: 'Price, high to low', sort: 'price', dir: 'desc' },
  { key: 'edited', label: 'Last edited', sort: 'edited', dir: 'desc' },
  { key: 'orders', label: 'Most ordered', sort: 'orders', dir: 'desc' },
  { key: 'rating', label: 'Highest rated', sort: 'rating', dir: 'desc' },
];

const SOLD_OUT_LONGEST: MenuSortChoice = {
  key: 'sold-out-longest',
  label: 'Sold out longest',
  sort: 'sold-out-longest',
  dir: 'asc',
};

/** The "Sort by" choices; the Sold out today tab adds and starts with "Sold out longest". */
export const menuSortChoices = (tab: DishTab): readonly MenuSortChoice[] =>
  tab === 'soldout' ? [SOLD_OUT_LONGEST, ...SORT_CHOICES] : SORT_CHOICES;

export const defaultMenuSort = (tab: DishTab): DishSort =>
  tab === 'soldout' ? 'sold-out-longest' : 'menu';

/** The select's value for a query: the choice it matches, else the tab's default. */
export function menuSortKey(query: DishesQuery): string {
  const sort = query.sort ?? defaultMenuSort(query.tab);
  const choices = menuSortChoices(query.tab);
  const exact = choices.find((choice) => choice.sort === sort && choice.dir === query.dir);
  const loose = choices.find((choice) => choice.sort === sort);
  return (exact ?? loose ?? choices[0])?.key ?? 'menu';
}

/** A header's sort button: its natural direction first, then the other way. */
export function withMenuSort(query: DishesQuery, sort: DishSort): DishesQuery {
  const current = query.sort ?? defaultMenuSort(query.tab);
  const natural = sort === 'name' || sort === 'price' ? 'asc' : 'desc';
  const dir = current === sort ? (query.dir === 'asc' ? 'desc' : 'asc') : natural;
  return { ...query, sort, dir, page: 1 };
}

// ------------------------------------------------------------------ labels

export const MENU_TABS_IN_ORDER: readonly DishTab[] = ['on', 'soldout', 'hidden', 'drafts', 'all'];

export const MENU_TAB_LABELS: Record<DishTab, string> = {
  on: 'On the menu',
  soldout: 'Sold out today',
  hidden: 'Hidden',
  drafts: 'Drafts',
  all: 'All',
};

export const MENU_COUNT_KEYS = {
  on: 'on',
  soldout: 'soldOut',
  hidden: 'hidden',
  drafts: 'drafts',
  all: 'all',
} as const satisfies Record<DishTab, string>;

/** "Hidden, 1 dish" (A140.2): the tab link's name, since its count chip is drawn by CSS. */
export const menuTabName = (tab: DishTab, count: number) =>
  `${MENU_TAB_LABELS[tab]}, ${count === 1 ? '1 dish' : `${count} dishes`}`;

export const FIX_LABELS: Record<DishFix, string> = {
  'no-photo': 'No photo',
  'no-credit': 'Credit missing',
  'old-sold-out': 'Sold out since before today',
};

export const TAG_LABELS: Record<DishTag, string> = {
  VEGETARIAN: 'Vegetarian',
  VEGAN: 'Vegan',
  SPICY: 'Spicy',
};

export const MENU_CUISINES = CUISINES;
export const MENU_TAGS = TAGS;

/** The dish's own page; a new one has its own address. */
export function dishHref(id: string): Route {
  const href = `${MENU_PATH}/${id}`;
  return UUID.test(id) && isSitePath(href) ? href : MENU_PATH;
}

/** "View on the site" (opens in a new tab). */
export function dishSiteHref(slug: string): Route {
  const href = `/menu/${encodeURIComponent(slug)}`;
  return isSitePath(href) ? href : '/menu';
}

export const MENU_PAGE_SIZE = DISH_LIMITS.listPage;
