'use client';

import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  campaignAction,
  campaignHistoryAction,
  campaignNotesAction,
  campaignsListAction,
  campaignsTimelineAction,
  placementsNowAction,
} from '@/server/modules/campaigns/actions';
import type {
  CampaignHistoryPage,
  CampaignNotes,
  CampaignNotesInput,
  CampaignsPage,
  CampaignsQuery,
  CampaignView,
  PlacementsNow,
  Timeline,
} from '@/server/modules/campaigns/schema';
import {
  couponAction,
  couponFiguresAction,
  couponHistoryAction,
  couponsListAction,
  couponUsesAction,
  pickableCouponsAction,
  previewCustomerWordsAction,
} from '@/server/modules/coupons/actions';
import type {
  CouponFigures,
  CouponHistoryPage,
  CouponsPage,
  CouponsQuery,
  CouponUsesPage,
  CouponView,
  CustomerWordsPreview,
  PickableCoupon,
} from '@/server/modules/coupons/schema';
import { type ActionFailure, callAction } from '@/lib/action-result';

/*
 * The campaign and coupon screens' reads in the browser (F12 design, "Data shown"): lists keep
 * their previous page while the next comes and refresh every 30 to 60 s while visible; pages and
 * cards refetch on `campaigns.changed` / `coupons.changed`; history pages by 50.
 */

export const promotionKeys = {
  campaigns: ['campaigns'] as const,
  campaignList: (query: CampaignsQuery) => ['campaigns', 'list', query] as const,
  placementsNow: ['campaigns', 'now'] as const,
  timeline: (from: string | null, placement: CampaignsQuery['placement']) =>
    ['campaigns', 'timeline', from, placement] as const,
  campaign: (id: string) => ['campaigns', 'one', id] as const,
  campaignHistory: (id: string) => ['campaigns', 'history', id] as const,
  notes: (input: CampaignNotesInput) => ['campaigns', 'notes', input] as const,
  coupons: ['coupons'] as const,
  couponList: (query: CouponsQuery) => ['coupons', 'list', query] as const,
  coupon: (id: string) => ['coupons', 'one', id] as const,
  uses: (id: string, filter: object) => ['coupons', 'uses', id, filter] as const,
  figures: (id: string) => ['coupons', 'figures', id] as const,
  couponHistory: (id: string) => ['coupons', 'history', id] as const,
  pickable: ['coupons', 'pickable'] as const,
  customerWords: (couponId: string | null, terms: unknown) =>
    ['coupons', 'words', couponId, terms] as const,
};

/** A failed read, with the server's code kept (signed out, rate limited, not found). */
export class PromotionsReadError extends Error {
  readonly failure: ActionFailure;
  constructor(failure: ActionFailure) {
    super(failure.message);
    this.name = 'PromotionsReadError';
    this.failure = failure;
  }
}

export async function read<T>(run: () => Promise<{ data?: T } | undefined>): Promise<T> {
  const outcome = await callAction(run);
  if (!outcome.ok) throw new PromotionsReadError(outcome.error);
  return outcome.data;
}

export const failureOf = (error: unknown) =>
  error instanceof PromotionsReadError ? error.failure : null;

export const signedOutError = (error: unknown) => failureOf(error)?.code === 'UNAUTHENTICATED';

const LIST_REFRESH_MS = 60_000;

// ------------------------------------------------------------------ campaigns

export function useCampaignsList(
  query: CampaignsQuery,
  initial: CampaignsPage | null,
  enabled: boolean,
) {
  const seed = initial && JSON.stringify(initial.query) === JSON.stringify(query) ? initial : null;
  return useQuery<CampaignsPage>({
    queryKey: promotionKeys.campaignList(query),
    queryFn: () => read(() => campaignsListAction(query)),
    initialData: seed ?? undefined,
    initialDataUpdatedAt: seed ? Date.parse(seed.serverNow) : undefined,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    // The relative words ("starts in 30 min") are the server's; they refresh with the rows.
    refetchInterval: enabled ? LIST_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export function usePlacementsNow(initial: PlacementsNow | null, enabled: boolean) {
  return useQuery<PlacementsNow>({
    queryKey: promotionKeys.placementsNow,
    queryFn: () => read(() => placementsNowAction()),
    initialData: initial ?? undefined,
    initialDataUpdatedAt: initial ? Date.parse(initial.serverNow) : undefined,
    staleTime: 5_000,
    // "What a visitor gets at 5:30 pm" follows the minute (A103.6).
    refetchInterval: enabled ? 60_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export function useTimeline(
  from: string | null,
  placement: CampaignsQuery['placement'],
  initial: Timeline | null,
  enabled: boolean,
) {
  return useQuery<Timeline>({
    queryKey: promotionKeys.timeline(from, placement),
    queryFn: () =>
      read(() =>
        campaignsTimelineAction({
          ...(from ? { from } : {}),
          ...(placement === 'all' ? {} : { placement }),
        }),
      ),
    initialData: initial ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: 5_000,
    refetchInterval: enabled ? LIST_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    enabled,
    retry: false,
  });
}

export function useCampaign(initial: CampaignView, enabled: boolean) {
  return useQuery<CampaignView>({
    queryKey: promotionKeys.campaign(initial.id),
    queryFn: () => read(() => campaignAction({ campaignId: initial.id })),
    initialData: initial,
    initialDataUpdatedAt: Date.parse(initial.serverNow),
    staleTime: 2_000,
    refetchInterval: enabled ? 60_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export function useCampaignNotes(input: CampaignNotesInput | null, enabled: boolean) {
  return useQuery<CampaignNotes>({
    queryKey: promotionKeys.notes(input ?? {}),
    queryFn: () => read(() => campaignNotesAction(input ?? {})),
    enabled: enabled && input !== null,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: false,
  });
}

export function useCampaignHistory(
  campaignId: string,
  initial: CampaignHistoryPage | null,
  enabled: boolean,
) {
  return useInfiniteQuery({
    queryKey: promotionKeys.campaignHistory(campaignId),
    queryFn: ({ pageParam }) =>
      read(() =>
        campaignHistoryAction({ campaignId, ...(pageParam ? { cursor: pageParam } : {}) }),
      ),
    initialPageParam: '',
    getNextPageParam: (last: CampaignHistoryPage) => last.nextCursor ?? undefined,
    ...(initial ? { initialData: { pages: [initial], pageParams: [''] } } : {}),
    enabled,
    retry: false,
  });
}

export function usePickableCoupons(enabled: boolean, initial?: PickableCoupon[]) {
  return useQuery<PickableCoupon[]>({
    queryKey: promotionKeys.pickable,
    queryFn: () => read(() => pickableCouponsAction()),
    ...(initial ? { initialData: initial } : {}),
    staleTime: 30_000,
    enabled,
    retry: false,
  });
}

// ------------------------------------------------------------------ coupons

const COUPON_REFRESH_MS = 30_000;

export function useCouponsList(query: CouponsQuery, initial: CouponsPage | null, enabled: boolean) {
  const seed = initial && JSON.stringify(initial.query) === JSON.stringify(query) ? initial : null;
  return useQuery<CouponsPage>({
    queryKey: promotionKeys.couponList(query),
    queryFn: () => read(() => couponsListAction(query)),
    initialData: seed ?? undefined,
    initialDataUpdatedAt: seed ? Date.parse(seed.serverNow) : undefined,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    // A111.4: checkouts take uses; the list follows every 30 s while visible.
    refetchInterval: enabled ? COUPON_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export function useCoupon(initial: CouponView, enabled: boolean) {
  return useQuery<CouponView>({
    queryKey: promotionKeys.coupon(initial.id),
    queryFn: () => read(() => couponAction({ couponId: initial.id })),
    initialData: initial,
    initialDataUpdatedAt: Date.parse(initial.serverNow),
    staleTime: 2_000,
    refetchInterval: enabled ? COUPON_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export interface UsesFilter {
  status?: 'all' | 'used' | 'on-hold' | 'given-back';
  from?: string;
  to?: string;
  first?: boolean;
  q?: string;
  page?: number;
}

export function useCouponUses(couponId: string, filter: UsesFilter, enabled: boolean) {
  return useQuery<CouponUsesPage>({
    queryKey: promotionKeys.uses(couponId, filter),
    queryFn: () => read(() => couponUsesAction({ couponId, ...filter })),
    placeholderData: keepPreviousData,
    staleTime: 5_000,
    refetchInterval: enabled ? COUPON_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    enabled,
    retry: false,
  });
}

export function useCouponFigures(couponId: string, enabled: boolean) {
  return useQuery<CouponFigures>({
    queryKey: promotionKeys.figures(couponId),
    queryFn: () => read(() => couponFiguresAction({ couponId })),
    staleTime: 5_000,
    refetchInterval: enabled ? COUPON_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    enabled,
    retry: false,
  });
}

export function useCouponHistory(couponId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: promotionKeys.couponHistory(couponId),
    queryFn: ({ pageParam }) =>
      read(() => couponHistoryAction({ couponId, ...(pageParam ? { cursor: pageParam } : {}) })),
    initialPageParam: '',
    getNextPageParam: (last: CouponHistoryPage) => last.nextCursor ?? undefined,
    enabled,
    retry: false,
  });
}

/** "What customers see" for these terms; a saved coupon's id lets a kept start read its own. */
export function useCustomerWords(couponId: string | null, terms: unknown, enabled: boolean) {
  return useQuery<CustomerWordsPreview>({
    queryKey: promotionKeys.customerWords(couponId, terms),
    queryFn: () =>
      read(() => previewCustomerWordsAction({ ...(couponId ? { couponId } : {}), terms })),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    enabled,
    retry: false,
  });
}
