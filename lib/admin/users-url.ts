import type { Route } from 'next';
import { isSitePath } from '@/lib/navigation';
import type { UsersQuery, UserTab } from '@/server/modules/users/schema';

/*
 * The user list lives in its address (F11 A86.5, design 1.2): tab, search, filters, sort and
 * page, so a reload, Back and a shared link show the same list. Defaults are left out.
 */

export const USERS_PATH: Route = '/admin/users';

type Sort = UsersQuery['sort'];

/** Each sort's first direction: newest, last seen and most orders first; names A to Z. */
export const defaultDirOf = (sort: Sort): 'asc' | 'desc' => (sort === 'name' ? 'asc' : 'desc');

/** The address of `query`, with only what differs from the defaults. */
export function usersHref(query: UsersQuery): Route {
  const params = new URLSearchParams();
  if (query.tab !== 'all') params.set('tab', query.tab);
  if (query.q) params.set('q', query.q);
  for (const role of query.role) params.append('role', role);
  if (query.status !== 'any') params.set('status', query.status);
  for (const flag of query.flag) params.append('flag', flag);
  if (query.joinedFrom) params.set('joinedFrom', query.joinedFrom);
  if (query.joinedTo) params.set('joinedTo', query.joinedTo);
  if (query.seen !== 'any') params.set('seen', query.seen);
  if (query.sort !== 'joined' || query.dir !== 'desc') {
    params.set('sort', query.sort);
    params.set('dir', query.dir);
  }
  if (query.page > 1) params.set('page', String(query.page));
  const search = params.toString();
  const href = search ? `${USERS_PATH}?${search}` : USERS_PATH;
  return isSitePath(href) ? href : USERS_PATH;
}

/** Another tab: search and filters stay, the page goes back to 1. */
export const withTab = (query: UsersQuery, tab: UserTab): UsersQuery => ({
  ...query,
  tab,
  page: 1,
});

export type FilterPatch = Partial<
  Pick<UsersQuery, 'q' | 'role' | 'status' | 'flag' | 'joinedFrom' | 'joinedTo' | 'seen'>
>;

/** A filter or search changed: back to page 1. */
export const withFilters = (query: UsersQuery, patch: FilterPatch): UsersQuery => ({
  ...query,
  ...patch,
  page: 1,
});

/** No filters (the search stays unless asked). */
export const NO_FILTERS: Required<Omit<FilterPatch, 'q' | 'joinedFrom' | 'joinedTo'>> & {
  joinedFrom: undefined;
  joinedTo: undefined;
} = {
  role: [],
  status: 'any',
  flag: [],
  joinedFrom: undefined,
  joinedTo: undefined,
  seen: 'any',
};

/** A sort header pressed: the same column flips its direction; another starts at its default. */
export function withSort(query: UsersQuery, sort: Sort): UsersQuery {
  const dir = query.sort === sort ? (query.dir === 'asc' ? 'desc' : 'asc') : defaultDirOf(sort);
  return { ...query, sort, dir, page: 1 };
}

/** The phone and tablet sort menu: one choice per row ("Oldest first" is joined, ascending). */
export const SORT_CHOICES = [
  { key: 'joined-desc', label: 'Newest first', sort: 'joined', dir: 'desc' },
  { key: 'joined-asc', label: 'Oldest first', sort: 'joined', dir: 'asc' },
  { key: 'seen-desc', label: 'Last seen', sort: 'seen', dir: 'desc' },
  { key: 'orders-desc', label: 'Most orders', sort: 'orders', dir: 'desc' },
  { key: 'name-asc', label: 'Name A–Z', sort: 'name', dir: 'asc' },
] as const satisfies readonly { key: string; label: string; sort: Sort; dir: 'asc' | 'desc' }[];

export const sortChoiceOf = (query: UsersQuery) =>
  SORT_CHOICES.find((choice) => choice.sort === query.sort && choice.dir === query.dir)?.key ??
  'joined-desc';

export const withPage = (query: UsersQuery, page: number): UsersQuery => ({ ...query, page });

/**
 * The channels a staff list listens on for `users.changed` (contract §6): customers, applicants
 * and partners for SUPPORT, ADMIN and the demo admin; staff accounts for the admin role only
 * (ADMIN and the demo admin), never SUPPORT (U16). Nothing once the session has ended.
 */
export function usersLiveChannels(
  role: string,
  ended: boolean,
): { users: boolean; staff: boolean } {
  if (ended || (role !== 'support' && role !== 'admin')) return { users: false, staff: false };
  return { users: true, staff: role === 'admin' };
}

/** How many filters are on (the Filters button's "Filters · 2"). The search isn't one. */
export function activeFilterCount(query: UsersQuery): number {
  return (
    query.role.length +
    (query.status === 'any' ? 0 : 1) +
    query.flag.length +
    (query.joinedFrom || query.joinedTo ? 1 : 0) +
    (query.seen === 'any' ? 0 : 1)
  );
}

export const hasFilters = (query: UsersQuery) => activeFilterCount(query) > 0;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A staff address built from a server id: anything but a uuid falls back to the list. */
function idHref(base: string, id: string, fallback: Route, query = ''): Route {
  if (!UUID.test(id)) return fallback;
  const href = `${base}/${id}${query}`;
  return isSitePath(href) ? href : fallback;
}

/** One account's page; History is `?view=history` (design 2.1). */
export const accountHref = (userId: string, view: 'overview' | 'history' = 'overview'): Route =>
  idHref('/admin/users', userId, USERS_PATH, view === 'history' ? '?view=history' : '');

export const orderHref = (orderId: string): Route =>
  idHref('/admin/orders', orderId, '/admin/orders');

export const caseHref = (caseId: string): Route =>
  idHref('/admin/support', caseId, '/admin/support');

export const partnerHref = (partnerId: string): Route =>
  idHref('/admin/partners', partnerId, '/admin/partners');

/** F10 3.23: the partner page's Reports section. */
export const partnerReportsHref = (partnerId: string): Route =>
  idHref('/admin/partners', partnerId, '/admin/partners', '?view=reports');
