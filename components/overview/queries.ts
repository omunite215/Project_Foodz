'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  overviewCampaignsAction,
  overviewCodesAction,
  overviewCouriersAction,
  overviewDeliveryAction,
  overviewDishesAction,
  overviewOrdersAction,
  overviewPaymentsAction,
  overviewRefundsAction,
  overviewSalesAction,
  overviewTodayAction,
} from '@/server/modules/analytics/actions';
import type {
  DishesQuery,
  RangeQuery,
  SectionOf,
  TodaySoFar,
} from '@/server/modules/analytics/schema';
import type { SectionId } from '@/lib/analytics/sections';
import { ReadError } from '@/components/partner-review/queries';
import { type ActionOutcome, callAction } from '@/lib/action-result';

/*
 * The overview in the browser (F16 design 1): each section reads on its own, so a slow or
 * failed one never holds the others, and keeps its figures on screen while a new range comes.
 * Read again when the tab comes back.
 */

export { ReadError };

export type DishOptions = Pick<DishesQuery, 'sort' | 'cuisine'>;

export const overviewKeys = {
  all: ['analytics', 'overview'] as const,
  today: () => ['analytics', 'overview', 'today'] as const,
  section: (section: SectionId, query: RangeQuery, dishes: DishOptions | null) =>
    ['analytics', 'overview', section, query, dishes] as const,
};

type Reader<S extends SectionId> = (
  query: RangeQuery,
  dishes: DishOptions | null,
) => Promise<ActionOutcome<SectionOf<S>>>;

const READERS: { [S in SectionId]: Reader<S> } = {
  sales: (query) => callAction(() => overviewSalesAction(query)),
  orders: (query) => callAction(() => overviewOrdersAction(query)),
  payments: (query) => callAction(() => overviewPaymentsAction(query)),
  refunds: (query) => callAction(() => overviewRefundsAction(query)),
  codes: (query) => callAction(() => overviewCodesAction(query)),
  campaigns: (query) => callAction(() => overviewCampaignsAction(query)),
  dishes: (query, dishes) =>
    callAction(() =>
      overviewDishesAction({
        ...query,
        sort: dishes?.sort ?? 'sold',
        cuisine: dishes?.cuisine ?? 'all',
      }),
    ),
  delivery: (query) => callAction(() => overviewDeliveryAction(query)),
  couriers: (query) => callAction(() => overviewCouriersAction(query)),
};

async function readSection<S extends SectionId>(
  section: S,
  query: RangeQuery,
  dishes: DishOptions | null,
): Promise<SectionOf<S>> {
  const read: Reader<S> = READERS[section];
  const outcome = await read(query, dishes);
  if (!outcome.ok) throw new ReadError(outcome.error);
  return outcome.data;
}

export function useOverviewSection<S extends SectionId>(
  section: S,
  query: RangeQuery,
  dishes: DishOptions | null,
  enabled: boolean,
) {
  return useQuery<SectionOf<S>>({
    queryKey: overviewKeys.section(section, query, dishes),
    queryFn: () => readSection(section, query, dishes),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

async function readToday(): Promise<TodaySoFar> {
  const outcome = await callAction(() => overviewTodayAction({}));
  if (!outcome.ok) throw new ReadError(outcome.error);
  return outcome.data;
}

export function useTodaySoFar(enabled: boolean) {
  return useQuery<TodaySoFar>({
    queryKey: overviewKeys.today(),
    queryFn: readToday,
    staleTime: 60_000,
    refetchInterval: enabled ? 5 * 60_000 : false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}
