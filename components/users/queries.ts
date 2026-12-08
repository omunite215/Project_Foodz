'use client';

import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  previewBanAction,
  userAccountAction,
  userHistoryAction,
  usersListAction,
} from '@/server/modules/users/actions';
import type {
  BanPreview,
  HistoryPage,
  UserAccountView,
  UsersPage,
  UsersQuery,
} from '@/server/modules/users/schema';
import { type ActionFailure, callAction } from '@/lib/action-result';

/*
 * The staff user screens' reads in the browser (F11 design, "Data shown"): the list keeps its
 * previous page while the next comes; the account page refetches on `users.changed` for its id,
 * on the ban's effect events and when the tab comes back; history pages by 50.
 */

export const userKeys = {
  all: ['users'] as const,
  list: (query: UsersQuery) => ['users', 'list', query] as const,
  account: (userId: string) => ['users', 'account', userId] as const,
  history: (userId: string) => ['users', 'history', userId] as const,
  preview: (userId: string, startAfterDelivery: boolean) =>
    ['users', 'preview', userId, startAfterDelivery] as const,
};

/** A failed read, with the server's code kept (404, signed out). */
export class UsersReadError extends Error {
  readonly failure: ActionFailure;
  constructor(failure: ActionFailure) {
    super(failure.message);
    this.name = 'UsersReadError';
    this.failure = failure;
  }
}

async function read<T>(run: () => Promise<{ data?: T } | undefined>): Promise<T> {
  const outcome = await callAction(run);
  if (!outcome.ok) throw new UsersReadError(outcome.error);
  return outcome.data;
}

export const signedOutError = (error: unknown) =>
  error instanceof UsersReadError && error.failure.code === 'UNAUTHENTICATED';

/** The list's refresh: every 60 s while visible, and when the tab comes back. */
const LIST_REFRESH_MS = 60_000;

export function useUsersList(query: UsersQuery, initial: UsersPage | null, enabled: boolean) {
  // The server's first page answers its own address only.
  const seed = initial && JSON.stringify(initial.query) === JSON.stringify(query) ? initial : null;
  return useQuery<UsersPage>({
    queryKey: userKeys.list(query),
    queryFn: () => read(() => usersListAction(query)),
    initialData: seed ?? undefined,
    initialDataUpdatedAt: seed ? Date.parse(seed.asOf) : undefined,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    refetchInterval: enabled ? LIST_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export function useUserAccount(initial: UserAccountView, enabled: boolean) {
  return useQuery<UserAccountView>({
    queryKey: userKeys.account(initial.id),
    queryFn: () => read(() => userAccountAction({ userId: initial.id })),
    initialData: initial,
    initialDataUpdatedAt: Date.parse(initial.asOf),
    staleTime: 2_000,
    // The effect lines turn done within seconds of a ban (A89.1).
    refetchInterval: (query) => {
      if (!enabled) return false;
      const data = query.state.data;
      return data?.ban?.effects.some((effect) => effect.state === 'pending') ? 3_000 : 30_000;
    },
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: enabled,
    enabled,
    retry: false,
  });
}

export function useUserHistory(userId: string, initial: HistoryPage | null, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: userKeys.history(userId),
    queryFn: ({ pageParam }) =>
      read(() => userHistoryAction({ userId, ...(pageParam ? { cursor: pageParam } : {}) })),
    initialPageParam: '',
    getNextPageParam: (last: HistoryPage) => last.nextCursor ?? undefined,
    ...(initial ? { initialData: { pages: [initial], pageParams: [''] } } : {}),
    enabled,
    retry: false,
  });
}

/** "What will happen" (A88.2): read on open and again before submit, never cached across opens. */
export function useBanPreview(
  userId: string,
  startAfterDelivery: boolean,
  enabled = true,
  /** Stories and tests: a preview already read. */
  seed?: BanPreview,
) {
  return useQuery<BanPreview>({
    ...(seed ? { initialData: seed } : {}),
    queryKey: userKeys.preview(userId, startAfterDelivery),
    queryFn: () =>
      read(() =>
        previewBanAction({ userId, ...(startAfterDelivery ? {} : { startAfterDelivery }) }),
      ),
    enabled,
    gcTime: 0,
    // A seeded preview (stories) isn't read again on mount; a real one is read on every open.
    staleTime: seed ? Number.POSITIVE_INFINITY : 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
