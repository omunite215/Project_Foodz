import { describe, expect, it } from 'vitest';
import {
  clearedMenuFilters,
  dishHref,
  dishSiteHref,
  hasMenuFilters,
  MENU_PATH,
  menuHref,
  menuQueryFrom,
  menuSortChoices,
  menuSortKey,
  menuTabName,
  withMenuFilter,
  withMenuSort,
  withMenuTab,
} from '@/lib/admin/menu-url';

const ID = '3f0c8a52-7d8e-4a43-9a0b-6b3f6f1f2a10';

describe('menu list address', () => {
  it('reads an empty address as the On the menu tab in menu order', () => {
    const query = menuQueryFrom({});
    expect(query.tab).toBe('on');
    expect(query.q).toBe('');
    expect(query.cuisine).toBeNull();
    expect(query.special).toBe(false);
    expect(query.tags).toEqual([]);
    expect(query.page).toBe(1);
    expect(menuHref(query)).toBe(MENU_PATH);
  });

  it('reads every filter leniently, whatever the case', () => {
    const query = menuQueryFrom({
      tab: 'hidden',
      q: 'mango',
      cuisine: 'THAI',
      special: '1',
      tags: 'Vegan,spicy',
      fix: 'no-photo',
      sort: 'price',
      dir: 'desc',
      page: '2',
    });
    expect(query).toMatchObject({
      tab: 'hidden',
      q: 'mango',
      cuisine: 'THAI',
      special: true,
      tags: ['VEGAN', 'SPICY'],
      fix: 'no-photo',
      sort: 'price',
      dir: 'desc',
      page: 2,
    });
  });

  it('round-trips a query through its address', () => {
    const query = menuQueryFrom({ tab: 'drafts', q: 'kimchi', tags: ['vegetarian'], page: '3' });
    const href = menuHref(query);
    expect(href).toBe('/admin/menu?tab=drafts&q=kimchi&tags=vegetarian&page=3');
    const search = Object.fromEntries(new URL(href, 'http://x').searchParams);
    expect(menuQueryFrom(search)).toEqual(query);
  });

  it('falls back to the defaults for values it does not know', () => {
    const query = menuQueryFrom({ tab: 'nope', cuisine: 'french', tags: 'gluten', page: 'x' });
    expect(query.tab).toBe('on');
    expect(query.cuisine).toBeNull();
    expect(query.tags).toEqual([]);
    expect(query.page).toBe(1);
  });

  it('keeps a long search to 200 characters', () => {
    expect(menuQueryFrom({ q: 'a'.repeat(300) }).q).toHaveLength(200);
  });

  it('goes back to page 1 on another tab or filter, and resets the sort on a tab change', () => {
    const query = menuQueryFrom({ sort: 'name', dir: 'desc', page: '4' });
    const tabbed = withMenuTab(query, 'soldout');
    expect(tabbed).toMatchObject({ tab: 'soldout', sort: undefined, dir: 'asc', page: 1 });
    expect(withMenuFilter(query, { special: true })).toMatchObject({ special: true, page: 1 });
  });

  it('clears search and filters but keeps the tab', () => {
    const query = menuQueryFrom({ tab: 'all', q: 'rice', cuisine: 'thai', fix: 'no-credit' });
    expect(hasMenuFilters(query)).toBe(true);
    const cleared = clearedMenuFilters(query);
    expect(cleared.tab).toBe('all');
    expect(cleared.q).toBe('');
    expect(hasMenuFilters(cleared)).toBe(false);
  });
});

describe('menu sort', () => {
  it('starts the Sold out today tab with Sold out longest', () => {
    expect(menuSortChoices('soldout')[0]?.key).toBe('sold-out-longest');
    expect(menuSortChoices('on').some((choice) => choice.key === 'sold-out-longest')).toBe(false);
    expect(menuSortKey(menuQueryFrom({ tab: 'soldout' }))).toBe('sold-out-longest');
    expect(menuSortKey(menuQueryFrom({}))).toBe('menu');
  });

  it('sorts a header by its natural direction first, then flips it', () => {
    const query = menuQueryFrom({});
    const byName = withMenuSort(query, 'name');
    expect(byName).toMatchObject({ sort: 'name', dir: 'asc', page: 1 });
    expect(withMenuSort(byName, 'name').dir).toBe('desc');
    expect(withMenuSort(query, 'orders').dir).toBe('desc');
    expect(menuSortKey(withMenuSort(byName, 'name'))).toBe('name-desc');
  });
});

describe('menu links', () => {
  it('names a tab with its count', () => {
    expect(menuTabName('hidden', 1)).toBe('Hidden, 1 dish');
    expect(menuTabName('on', 24)).toBe('On the menu, 24 dishes');
  });

  it('links a dish only by its id, and anything else back to the list', () => {
    expect(dishHref(ID)).toBe(`/admin/menu/${ID}`);
    expect(dishHref('../../users')).toBe(MENU_PATH);
    expect(dishSiteHref('mango-sticky-rice')).toBe('/menu/mango-sticky-rice');
  });
});
