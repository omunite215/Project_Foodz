'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { AuditView } from '@/lib/audit/view';
import { auditEntriesAction, auditEntryAction } from '@/server/modules/audit/actions';
import type { AuditPage } from '@/server/modules/audit/schema';
import type { AuditEntryDto } from '@/server/modules/audit/shape';
import { type ActionFailure, callAction } from '@/lib/action-result';

/*
 * The audit log's reads in the browser (F18 design 2.12): the list keeps its previous page while
 * the next comes; an entry is read once when its drawer opens.
 */

export class AuditReadError extends Error {
  readonly failure: ActionFailure;
  constructor(failure: ActionFailure) {
    super(failure.message);
    this.name = 'AuditReadError';
    this.failure = failure;
  }
}

async function read<T>(run: () => Promise<{ data?: T } | undefined>): Promise<T> {
  const outcome = await callAction(run);
  if (!outcome.ok) throw new AuditReadError(outcome.error);
  return outcome.data;
}

export const auditKeys = {
  all: ['audit'] as const,
  list: (view: AuditView, before: string | null) => ['audit', 'list', view, before] as const,
  entry: (id: string) => ['audit', 'entry', id] as const,
};

export function useAuditList(
  view: AuditView,
  before: string | null,
  initial: { key: string; page: AuditPage } | null,
) {
  const key = JSON.stringify([view, before]);
  const seed = initial && initial.key === key ? initial.page : undefined;
  return useQuery<AuditPage>({
    queryKey: auditKeys.list(view, before),
    queryFn: () => read(() => auditEntriesAction({ view, ...(before ? { before } : {}) })),
    initialData: seed,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useAuditEntry(id: string | null) {
  return useQuery<AuditEntryDto>({
    queryKey: auditKeys.entry(id ?? ''),
    queryFn: () => read(() => auditEntryAction({ id: id ?? '' })),
    enabled: id !== null,
    staleTime: 60_000,
    retry: false,
  });
}
