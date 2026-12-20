'use client';

import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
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
import {
  ACTION_TIMEOUT_MS,
  type ActionFailure,
  type ActionOutcome,
  INTERNAL_MESSAGE,
  isOffline,
  OFFLINE_MESSAGE,
  TIMEOUT_MESSAGE,
} from '@/lib/action-result';
import { refreshIn } from '@/lib/admin/refresh-at';

/*
 * The campaign and coupon screens' reads in the browser (F12 design, "Data shown"): lists keep
 * their previous page while the next comes and refresh every 30 to 60 s while visible; pages and
 * cards refetch on `campaigns.changed` / `coupons.changed`; history pages by 50. Every read goes
 * to a staff route handler (app/api/v1/admin), never through a Server Action: the browser sends
 * a page's Server Actions one at a time, so a read there would hold an Undo up behind it
 * (staff acceptance M1).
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

const API = '/api/v1/admin';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The route's refusal (the Server Actions' error object) as the screens read failures. */
function refusalOf(body: unknown): ActionFailure {
  if (!isRecord(body) || typeof body.message !== 'string') {
    return { code: 'INTERNAL', message: INTERNAL_MESSAGE };
  }
  const fieldErrors = isRecord(body.fieldErrors)
    ? Object.fromEntries(
        Object.entries(body.fieldErrors).flatMap(([key, value]) =>
          Array.isArray(value)
            ? [[key, value.filter((item): item is string => typeof item === 'string')]]
            : [],
        ),
      )
    : null;
  return {
    code: typeof body.code === 'string' ? body.code : 'INTERNAL',
    message: body.message,
    ...(fieldErrors ? { fieldErrors } : {}),
    ...(typeof body.retryAfterSeconds === 'number'
      ? { retryAfterSeconds: body.retryAfterSeconds }
      : {}),
    ...(isRecord(body.details) ? { details: body.details } : {}),
  };
}

export interface ReadOptions {
  /** POST, for reads whose input is a form or names a customer. */
  method?: 'GET' | 'POST';
  /** The query's own signal: a read the screen no longer needs is called off. */
  signal?: AbortSignal;
}

/**
 * One staff read: `path` under /api/v1/admin, the input as JSON (in `?input=` for GET, the body
 * for POST). Offline, a network failure, 15 s without an answer and the server's refusals all
 * come back as a `PromotionsReadError` with the Server Actions' codes.
 */
export async function readRoute<T>(
  path: string,
  input?: object,
  { method = 'GET', signal }: ReadOptions = {},
): Promise<T> {
  if (isOffline()) throw new PromotionsReadError({ code: 'OFFLINE', message: OFFLINE_MESSAGE });
  // Given up on after 15 s, or as soon as the screen calls it off.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ACTION_TIMEOUT_MS);
  const callOff = () => controller.abort();
  signal?.addEventListener('abort', callOff, { once: true });
  const query =
    method === 'GET' && input && Object.keys(input).length > 0
      ? `?input=${encodeURIComponent(JSON.stringify(input))}`
      : '';
  let response: Response;
  try {
    response = await fetch(`${API}${path}${query}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
      },
      ...(method === 'POST' ? { body: JSON.stringify(input ?? {}) } : {}),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    signal?.removeEventListener('abort', callOff);
    // Called off by the screen: the query library expects the abort itself.
    if (signal?.aborted) throw error;
    if (timedOut) throw new PromotionsReadError({ code: 'TIMEOUT', message: TIMEOUT_MESSAGE });
    throw new PromotionsReadError({ code: 'OFFLINE', message: OFFLINE_MESSAGE });
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', callOff);
  }
  if (signal?.aborted) throw signal.reason;
  if (timedOut) throw new PromotionsReadError({ code: 'TIMEOUT', message: TIMEOUT_MESSAGE });
  if (!response.ok) throw new PromotionsReadError(refusalOf(body));
  if (body === null) {
    throw new PromotionsReadError({ code: 'INTERNAL', message: INTERNAL_MESSAGE });
  }
  // The staff routes answer with exactly these shapes (server/modules/*/schema.ts).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return body as T;
}

/** A one-off read (a dialog's preview) as an outcome rather than a throw. */
export async function outcomeOf<T>(read: Promise<T>): Promise<ActionOutcome<T>> {
  try {
    return { ok: true, data: await read };
  } catch (error) {
    if (error instanceof PromotionsReadError) return { ok: false, error: error.failure };
    return { ok: false, error: { code: 'INTERNAL', message: INTERNAL_MESSAGE } };
  }
}

const id = encodeURIComponent;

export const failureOf = (error: unknown) =>
  error instanceof PromotionsReadError ? error.failure : null;

export const signedOutError = (error: unknown) => failureOf(error)?.code === 'UNAUTHENTICATED';

const LIST_REFRESH_MS = 60_000;

/**
 * The usual refresh, or sooner: just after the next start or end the last answer named, so a
 * campaign the sweep records late still changes on screen at its time (staff acceptance S10).
 */
const refreshAt =
  <T extends { serverNow: string }>(enabled: boolean, instants: (data: T) => (string | null)[]) =>
  (query: { state: { data: T | undefined; dataUpdatedAt: number } }) => {
    if (!enabled) return false as const;
    const { data, dataUpdatedAt } = query.state;
    if (!data) return LIST_REFRESH_MS;
    return refreshIn(instants(data), data.serverNow, Date.now() - dataUpdatedAt, LIST_REFRESH_MS);
  };

// ------------------------------------------------------------------ campaigns

export function useCampaignsList(
  query: CampaignsQuery,
  initial: CampaignsPage | null,
  enabled: boolean,
) {
  const seed = initial && JSON.stringify(initial.query) === JSON.stringify(query) ? initial : null;
  return useQuery<CampaignsPage>({
    queryKey: promotionKeys.campaignList(query),
    queryFn: ({ signal }) => readRoute<CampaignsPage>('/campaigns', query, { signal }),
    initialData: seed ?? undefined,
    initialDataUpdatedAt: seed ? Date.parse(seed.serverNow) : undefined,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    // The relative words ("starts in 30 min") are the server's; they refresh with the rows.
    refetchInterval: refreshAt<CampaignsPage>(enabled, (page) =>
      page.rows.flatMap((row) => [row.startsAt, row.endsAt, row.effectiveEndsAt]),
    ),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export function usePlacementsNow(initial: PlacementsNow | null, enabled: boolean) {
  return useQuery<PlacementsNow>({
    queryKey: promotionKeys.placementsNow,
    queryFn: ({ signal }) => readRoute<PlacementsNow>('/campaigns/now', undefined, { signal }),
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
    queryFn: ({ signal }) =>
      readRoute<Timeline>(
        '/campaigns/timeline',
        { ...(from ? { from } : {}), ...(placement === 'all' ? {} : { placement }) },
        { signal },
      ),
    initialData: initial ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: 5_000,
    refetchInterval: refreshAt<Timeline>(enabled, (timeline) =>
      timeline.lanes.flatMap((lane) => lane.bars.flatMap((bar) => [bar.startsAt, bar.endsAt])),
    ),
    refetchIntervalInBackground: false,
    enabled,
    retry: false,
  });
}

export function useCampaign(initial: CampaignView, enabled: boolean) {
  return useQuery<CampaignView>({
    queryKey: promotionKeys.campaign(initial.id),
    queryFn: ({ signal }) =>
      readRoute<CampaignView>(`/campaigns/${id(initial.id)}`, undefined, { signal }),
    initialData: initial,
    initialDataUpdatedAt: Date.parse(initial.serverNow),
    staleTime: 2_000,
    refetchInterval: refreshAt<CampaignView>(enabled, ({ schedule }) => [
      schedule.startsAt,
      schedule.endsAt,
      schedule.effectiveEndsAt,
    ]),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export function useCampaignNotes(input: CampaignNotesInput | null, enabled: boolean) {
  return useQuery<CampaignNotes>({
    queryKey: promotionKeys.notes(input ?? {}),
    queryFn: ({ signal }) =>
      readRoute<CampaignNotes>('/campaigns/notes', input ?? {}, { method: 'POST', signal }),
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
    queryFn: ({ pageParam, signal }) =>
      readRoute<CampaignHistoryPage>(
        `/campaigns/${id(campaignId)}/history`,
        pageParam ? { cursor: pageParam } : undefined,
        { signal },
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
    queryFn: ({ signal }) =>
      readRoute<PickableCoupon[]>('/coupons/pickable', undefined, { signal }),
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
    queryFn: ({ signal }) => readRoute<CouponsPage>('/coupons', query, { signal }),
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
    queryFn: ({ signal }) =>
      readRoute<CouponView>(`/coupons/${id(initial.id)}`, undefined, { signal }),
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
    queryFn: ({ signal }) =>
      readRoute<CouponUsesPage>(`/coupons/${id(couponId)}/uses`, filter, {
        method: 'POST',
        signal,
      }),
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
    queryFn: ({ signal }) =>
      readRoute<CouponFigures>(`/coupons/${id(couponId)}/figures`, undefined, { signal }),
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
    queryFn: ({ pageParam, signal }) =>
      readRoute<CouponHistoryPage>(
        `/coupons/${id(couponId)}/history`,
        pageParam ? { cursor: pageParam } : undefined,
        { signal },
      ),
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
    queryFn: ({ signal }) =>
      readRoute<CustomerWordsPreview>(
        '/coupons/words',
        { ...(couponId ? { couponId } : {}), terms },
        { method: 'POST', signal },
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    enabled,
    retry: false,
  });
}
