import type { Route } from 'next';
import { REVIEW_TABS, type ReviewTab } from '@/server/modules/reviews/schema';

/* Review moderation's address: `/admin/reviews?tab=hidden&page=2`, read leniently. */

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

function read(params: Params, key: string): string | undefined {
  if (params instanceof URLSearchParams) return params.get(key) ?? undefined;
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
}

export function reviewsQueryFrom(params: Params): { tab: ReviewTab; page: number } {
  const tab = REVIEW_TABS.find((known) => known === read(params, 'tab')) ?? 'waiting';
  const page = Number(read(params, 'page'));
  return { tab, page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1 };
}

export function reviewsHref(tab: ReviewTab, page: number): Route {
  const params = new URLSearchParams();
  if (tab !== 'waiting') params.set('tab', tab);
  if (page > 1) params.set('page', String(page));
  const search = params.toString();
  return search ? `/admin/reviews?${search}` : '/admin/reviews';
}
