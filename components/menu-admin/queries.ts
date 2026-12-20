'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  DishChange,
  DishEditorView,
  DishesPage,
  DishesQuery,
  DishFormContext,
  DishImpact,
  FieldCheck,
} from '@/server/modules/dishes/schema';
import { outcomeOf, readRoute } from '@/components/promotions/queries';

/*
 * The menu admin's reads in the browser (F12.5 design "Data shown", H14): every read goes to a
 * staff route handler under /api/v1/admin/menu, never through a Server Action, so a read never
 * holds an Undo up behind it. Lists keep their previous page while the next comes, and lists and
 * dishes refresh on focus and every 30 s while the tab is visible.
 */

export { failureOf, signedOutError } from '@/components/promotions/queries';

export const menuKeys = {
  all: ['menu'] as const,
  list: (query: DishesQuery) => ['menu', 'list', query] as const,
  formContext: ['menu', 'form-context'] as const,
  dish: (id: string) => ['menu', 'dish', id] as const,
};

const REFRESH_MS = 30_000;
const id = encodeURIComponent;

/** The list: GET without a search; a search goes by POST so it stays out of addresses and logs. */
export function readDishes(query: DishesQuery, signal?: AbortSignal) {
  if (query.q.trim().length >= 2) {
    return readRoute<DishesPage>('/menu/dishes/search', query, { method: 'POST', signal });
  }
  const { q: _q, ...rest } = query;
  return readRoute<DishesPage>('/menu/dishes', rest, { signal });
}

const sameQuery = (a: DishesQuery, b: DishesQuery) =>
  a.tab === b.tab &&
  a.q === b.q &&
  a.cuisine === b.cuisine &&
  a.special === b.special &&
  a.tags.join() === b.tags.join() &&
  a.fix === b.fix &&
  (a.sort ?? null) === (b.sort ?? null) &&
  a.dir === b.dir &&
  a.page === b.page;

export function useDishesList(query: DishesQuery, initial: DishesPage | null, enabled: boolean) {
  // The server's answer names the sort it used; the address may leave it out.
  const seed =
    initial && sameQuery({ ...initial.query, sort: query.sort ?? initial.query.sort }, query)
      ? initial
      : null;
  return useQuery<DishesPage>({
    queryKey: menuKeys.list(query),
    queryFn: ({ signal }) => readDishes(query, signal),
    initialData: seed ?? undefined,
    initialDataUpdatedAt: seed ? Date.parse(seed.serverNow) : undefined,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    refetchInterval: enabled ? REFRESH_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export function useDishFormContext(initial: DishFormContext | null, enabled: boolean) {
  return useQuery<DishFormContext>({
    queryKey: menuKeys.formContext,
    queryFn: ({ signal }) =>
      readRoute<DishFormContext>('/menu/form-context', undefined, { signal }),
    initialData: initial ?? undefined,
    initialDataUpdatedAt: initial ? Date.parse(initial.serverNow) : undefined,
    staleTime: 30_000,
    enabled,
    retry: false,
  });
}

export function useDish(initial: DishEditorView, enabled: boolean) {
  return useQuery<DishEditorView>({
    queryKey: menuKeys.dish(initial.id),
    queryFn: ({ signal }) =>
      readRoute<DishEditorView>(`/menu/dishes/${id(initial.id)}`, undefined, { signal }),
    initialData: initial,
    initialDataUpdatedAt: Date.parse(initial.serverNow),
    staleTime: 2_000,
    refetchInterval: enabled ? REFRESH_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

/** What a change would do, before any button (design 4.1), as an outcome. */
export const readImpact = (dishId: string, change: DishChange) =>
  outcomeOf(
    readRoute<DishImpact>(
      `/menu/dishes/${id(dishId)}/impact`,
      { dishId, change },
      { method: 'POST' },
    ),
  );

/** "Phở Bò is already on the menu (Vietnamese)." while the name is typed (A124.1). */
export const checkName = (name: string, dishId: string | null, signal?: AbortSignal) =>
  outcomeOf(
    readRoute<FieldCheck>(
      '/menu/checks/name',
      { name, ...(dishId ? { dishId } : {}) },
      { method: 'POST', signal },
    ),
  );

/** "/menu/japchae is free." while the address is typed (A124.3). */
export const checkAddress = (slug: string, dishId: string | null, signal?: AbortSignal) =>
  outcomeOf(
    readRoute<FieldCheck>(
      '/menu/checks/address',
      { slug, ...(dishId ? { dishId } : {}) },
      { method: 'POST', signal },
    ),
  );
