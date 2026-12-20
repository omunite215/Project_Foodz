'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { movedIds } from '@/lib/admin/held-rows';
import { readRoute } from './queries';

/*
 * Rows a list still shows after a change moved them off its tab (F12 design 1.10, staff
 * acceptance M4): the list's own read no longer holds them, so they are read again by id and
 * changed in place, where they stand, each time the list is read.
 */
export function useMovedRows<R extends { id: string }>({
  kind,
  shown,
  latest,
  readAt,
  enabled,
  patch,
}: {
  kind: 'campaigns' | 'coupons';
  /** The rows on screen. */
  shown: readonly R[];
  /** The list's last answer for this query; null while another query's rows stand in. */
  latest: { rows: readonly { id: string }[] } | null;
  /** When that answer came: each new answer reads the moved rows again. */
  readAt: number;
  enabled: boolean;
  patch: (row: R) => void;
}) {
  const moved = latest ? movedIds(shown, latest.rows) : [];
  const rows = useQuery({
    queryKey: [kind, 'rows', moved, readAt] as const,
    queryFn: ({ signal }) => readRoute<R[]>(`/${kind}/rows`, { ids: moved }, { signal }),
    enabled: enabled && moved.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 30_000,
    retry: false,
  });
  useEffect(() => {
    for (const row of rows.data ?? []) patch(row);
    // A new answer only; `patch` is a fresh function each render.
    // oxlint-disable-next-line react/exhaustive-deps, react/exhaustive-effect-dependencies
  }, [rows.data]);
}
