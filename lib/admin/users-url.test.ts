import { describe, expect, it } from 'vitest';
import {
  usersQueryFromSearch,
  usersQueryInput,
  type UsersQuery,
} from '@/server/modules/users/schema';
import {
  accountHref,
  activeFilterCount,
  hasFilters,
  sortChoiceOf,
  usersHref,
  withFilters,
  withSort,
  withTab,
  usersLiveChannels,
} from './users-url';

const base = (patch: Partial<UsersQuery> = {}): UsersQuery => ({
  ...usersQueryInput.parse({}),
  ...patch,
});

describe('the user list address (A86.5)', () => {
  it('leaves the defaults out', () => {
    expect(usersHref(base())).toBe('/admin/users');
  });

  it('keeps tab, search, repeated filters, sort and page, and reads back the same', () => {
    const query = base({
      tab: 'banned',
      q: 'mila',
      role: ['customer', 'partner'],
      flag: ['shared-phone'],
      status: 'ban-ends-7d',
      sort: 'name',
      dir: 'asc',
      page: 2,
    });
    const href = usersHref(query);
    expect(href).toBe(
      '/admin/users?tab=banned&q=mila&role=customer&role=partner&status=ban-ends-7d&flag=shared-phone&sort=name&dir=asc&page=2',
    );
    const params = new URL(href, 'http://x').searchParams;
    const search: Record<string, string | string[]> = {};
    for (const key of new Set(params.keys())) {
      const values = params.getAll(key);
      search[key] = values.length > 1 ? values : (values[0] ?? '');
    }
    expect(usersQueryFromSearch(search)).toEqual(query);
  });

  it('goes back to page 1 on a tab, filter or sort change', () => {
    const query = base({ page: 4 });
    expect(withTab(query, 'staff').page).toBe(1);
    expect(withFilters(query, { status: 'banned' }).page).toBe(1);
    expect(withSort(query, 'name')).toMatchObject({ sort: 'name', dir: 'asc', page: 1 });
  });

  it('flips the direction of the same column and starts another at its default', () => {
    expect(withSort(base(), 'joined').dir).toBe('asc');
    expect(withSort(base({ sort: 'name', dir: 'asc' }), 'name').dir).toBe('desc');
    expect(withSort(base({ sort: 'name' }), 'orders').dir).toBe('desc');
  });

  it('counts filters, not the search', () => {
    expect(activeFilterCount(base({ q: 'zz' }))).toBe(0);
    expect(hasFilters(base({ q: 'zz' }))).toBe(false);
    expect(
      activeFilterCount(
        base({
          role: ['customer'],
          flag: ['shared-card', 'no-two-factor'],
          joinedTo: '2026-11-01',
        }),
      ),
    ).toBe(4);
  });

  it('maps the phone sort menu to sort and direction', () => {
    expect(sortChoiceOf(base())).toBe('joined-desc');
    expect(sortChoiceOf(base({ dir: 'asc' }))).toBe('joined-asc');
    expect(sortChoiceOf(base({ sort: 'name', dir: 'asc' }))).toBe('name-asc');
  });

  it("builds an account's address from its id only", () => {
    const id = '0190a000-0000-7000-8000-000000000001';
    expect(accountHref(id)).toBe(`/admin/users/${id}`);
    expect(accountHref(id, 'history')).toBe(`/admin/users/${id}?view=history`);
    expect(accountHref('../../evil')).toBe('/admin/users');
  });

  it('listens for changes as SUPPORT, ADMIN and the demo admin; staff rows for the admin role only', () => {
    // The demo admin has the admin role (read-only): it hears both, masked by the server.
    expect(usersLiveChannels('admin', false)).toEqual({ users: true, staff: true });
    expect(usersLiveChannels('support', false)).toEqual({ users: true, staff: false });
    expect(usersLiveChannels('kitchen', false)).toEqual({ users: false, staff: false });
    expect(usersLiveChannels('admin', true)).toEqual({ users: false, staff: false });
  });
});
