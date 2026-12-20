import { describe, expect, it } from 'vitest';
import {
  campaignHref,
  campaignsAddressFrom,
  campaignsHref,
  campaignSortKey,
  campaignSortOf,
  campaignTabName,
  couponFilterChips,
  couponFilterCount,
  couponHref,
  couponsHref,
  couponsQueryFrom,
  couponTabName,
  withCampaignSort,
  withCampaignTab,
  withCouponFilters,
} from './promotions-url';

const ID = '0196a1b2-0000-7000-8000-000000000103';

describe('the campaign list address', () => {
  it('reads the defaults from an empty address and writes none of them back', () => {
    const address = campaignsAddressFrom({});
    expect(address).toEqual({
      query: { tab: 'live', q: '', placement: 'all', page: 1 },
      view: 'list',
      from: null,
    });
    expect(campaignsHref(address)).toBe('/admin/campaigns');
  });

  it('keeps tab, search, placement, sort, page, view and week', () => {
    const address = campaignsAddressFrom({
      tab: 'scheduled',
      q: 'thai',
      placement: 'bar',
      sort: 'end',
      dir: 'desc',
      page: '2',
      view: 'timeline',
      from: '2027-01-01',
    });
    expect(campaignsHref(address)).toBe(
      '/admin/campaigns?tab=scheduled&q=thai&placement=bar&sort=end&dir=desc&page=2&view=timeline&from=2027-01-01',
    );
  });

  it('falls back on unknown values', () => {
    const address = campaignsAddressFrom({
      tab: 'nope',
      placement: 'sky',
      page: 'x',
      view: 'grid',
      from: 'soon',
    });
    expect(address.query.tab).toBe('live');
    expect(address.query.placement).toBe('all');
    expect(address.query.page).toBe(1);
    expect(address.view).toBe('list');
    expect(address.from).toBeNull();
  });

  it("uses each tab's own order until a sort is chosen", () => {
    const { query } = campaignsAddressFrom({ tab: 'scheduled' });
    expect(campaignSortOf(query)).toEqual({ sort: 'start', dir: 'asc' });
    expect(campaignSortKey({ ...query, tab: 'ended' })).toBe('end-desc');
    const sorted = withCampaignSort(query, 'start');
    expect(sorted).toMatchObject({ sort: 'start', dir: 'desc', page: 1 });
    expect(withCampaignSort(query, 'edited')).toMatchObject({ sort: 'edited', dir: 'desc' });
    // Another tab goes back to its own order.
    expect(withCampaignTab(sorted, 'drafts')).toEqual({
      tab: 'drafts',
      q: '',
      placement: 'all',
      page: 1,
    });
  });

  it('names tabs with their counts and links a campaign', () => {
    expect(campaignTabName('live', 4)).toBe('Live, 4 campaigns');
    expect(campaignTabName('drafts', 1)).toBe('Drafts, 1 campaign');
    expect(campaignHref(ID)).toBe(`/admin/campaigns/${ID}`);
    expect(campaignHref(ID, 'history')).toBe(`/admin/campaigns/${ID}?view=history`);
  });
});

describe('the coupon list address', () => {
  it('reads the defaults from an empty address and writes none back', () => {
    const query = couponsQueryFrom({});
    expect(query).toEqual({
      tab: 'on',
      q: '',
      type: [],
      cuisine: [],
      first: false,
      campaign: false,
      sort: 'created',
      page: 1,
    });
    expect(couponsHref(query)).toBe('/admin/coupons');
  });

  it('keeps repeated filters, flags and the sort', () => {
    const query = couponsQueryFrom({
      tab: 'off',
      q: 'kbbq 5',
      type: ['percent', 'freeDelivery'],
      cuisine: 'THAI',
      first: '1',
      campaign: '1',
      sort: 'uses',
      page: '3',
    });
    expect(couponFilterCount(query)).toBe(5);
    expect(couponsHref(query)).toBe(
      `/admin/coupons?tab=off&q=${encodeURIComponent(query.q).replace(/%20/g, '+')}&type=percent&type=freeDelivery&cuisine=THAI&first=1&campaign=1&sort=uses&page=3`,
    );
    expect(couponFilterChips(query).map((chip) => chip.label)).toEqual([
      '% off',
      'Free delivery',
      'Thai',
      'First order only',
      'Shown by a campaign',
    ]);
  });

  it('leaves filters out of the store credit address', () => {
    const query = { ...couponsQueryFrom({ first: '1' }), tab: 'credit' as const };
    expect(couponsHref(query)).toBe('/admin/coupons?tab=credit');
  });

  it('goes back to page 1 when a filter changes', () => {
    const query = couponsQueryFrom({ page: '4' });
    expect(withCouponFilters(query, { first: true })).toMatchObject({ first: true, page: 1 });
  });

  it('names tabs and links a coupon', () => {
    expect(couponTabName('on', 5)).toBe('On, 5 coupons');
    expect(couponTabName('credit', 3)).toBe('Store credit, 3 credits');
    expect(couponTabName('off', 1)).toBe('Off, 1 coupon');
    expect(couponHref(ID)).toBe(`/admin/coupons/${ID}`);
    expect(couponHref(ID, 'uses')).toBe(`/admin/coupons/${ID}?view=uses`);
  });
});
