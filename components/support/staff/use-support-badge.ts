'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supportBadgeAction } from '@/server/modules/support/staff-actions';
import type { SupportBadge } from '@/server/modules/support/schema';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { callAction } from '@/lib/action-result';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';

/*
 * The support count and the urgent cases nobody has taken (F10 design 3.1, 3.2): one read shared
 * by the sidebar and the banner, again within 2 s of `support.changed` (on the demo channel for
 * the demo admin) and every minute.
 */

export const SUPPORT_KEYS = {
  badge: ['support-badge'] as const,
  queue: ['support-queue'] as const,
  case: (caseId: string) => ['support-case', caseId] as const,
};

export function useSupportBadge(): SupportBadge | null {
  const shell = useStaffShell();
  const queryClient = useQueryClient();
  const enabled = shell.screens.includes('support');
  const query = useQuery({
    queryKey: SUPPORT_KEYS.badge,
    enabled,
    refetchInterval: 60_000,
    queryFn: async () => {
      const outcome = await callAction(() => supportBadgeAction({}));
      if (!outcome.ok) throw new Error(outcome.error.message);
      return outcome.data;
    },
  });
  useChannelEvent(
    enabled ? (shell.readOnly ? channels.supportDemo : channels.support) : null,
    'support.changed',
    () => {
      void queryClient.invalidateQueries({ queryKey: SUPPORT_KEYS.badge });
      void queryClient.invalidateQueries({ queryKey: SUPPORT_KEYS.queue });
    },
  );
  return query.data ?? null;
}
