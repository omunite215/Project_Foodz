'use client';

import {
  CalendarClock,
  CircleX,
  Hourglass,
  LockKeyhole,
  LogOut,
  type LucideIcon,
  PenLine,
  ShieldBan,
  ShieldCheck,
  Undo2,
  UserCog,
} from 'lucide-react';
import type { RefObject } from 'react';
import type { HistoryKind, HistoryPage } from '@/server/modules/users/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { historyDays } from '@/lib/admin/users-text';
import { useUserHistory } from './queries';

/*
 * The account's history (F11 design 2.9, A87.6): newest first, grouped by day, 50 at a time.
 * Nothing on it can be edited or deleted, so no entry has a control (K1).
 */

const ICONS: Record<HistoryKind, LucideIcon> = {
  banned: ShieldBan,
  'ban-pending': Hourglass,
  'ban-started': ShieldBan,
  'ban-undone': Undo2,
  'ban-lifted': ShieldCheck,
  'ban-expired': CalendarClock,
  'ban-cancelled': CircleX,
  'ban-ends-changed': CalendarClock,
  'ban-reason-changed': PenLine,
  'role-changed': UserCog,
  'signed-out-everywhere': LogOut,
  'sign-in-attempts': LockKeyhole,
};

export function AccountHistory({
  userId,
  initial,
  enabled,
  headingRef,
}: {
  userId: string;
  initial: HistoryPage | null;
  enabled: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const history = useUserHistory(userId, initial, enabled);
  const entries = history.data?.pages.flatMap((page) => page.entries) ?? [];
  const days = historyDays(entries);
  return (
    <section aria-labelledby="history-title" className="mx-auto max-w-[760px]">
      <h2
        ref={headingRef}
        id="history-title"
        tabIndex={-1}
        className="text-body-2 font-semibold text-neutral-1 outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid"
      >
        Account history
      </h2>
      {history.isError && entries.length === 0 ? (
        <FormAlert
          variant="error"
          className="mt-4"
          action={
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={() => void history.refetch()}
            >
              Try again
            </Button>
          }
        >
          We couldn&apos;t load the history. Try again.
        </FormAlert>
      ) : history.isPending ? (
        <p className="mt-4 text-body-5 text-neutral-3">Loading…</p>
      ) : days.length === 0 ? (
        <p className="mt-4 text-body-5 text-neutral-3">Nothing has happened to this account yet.</p>
      ) : (
        days.map((day) => (
          <div key={day.dayKey}>
            <h3 className="mt-6 text-body-5 font-semibold text-neutral-3">{day.dayWords}</h3>
            <ol className="mt-1">
              {day.entries.map((entry) => {
                const Icon = ICONS[entry.kind];
                return (
                  <li key={entry.id} className="relative flex gap-3 py-3">
                    <span
                      aria-hidden
                      className="relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full bg-neutral-7"
                    >
                      <Icon className="size-3.5 text-neutral-3" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-body-4 text-neutral-1 [overflow-wrap:anywhere]">
                        {entry.hidden ? 'Hidden for demo staff' : entry.sentence}
                      </p>
                      {entry.hidden
                        ? null
                        : entry.details.map((detail) => (
                            <p
                              key={detail}
                              className="mt-0.5 text-body-5 whitespace-pre-wrap text-neutral-2 [overflow-wrap:anywhere]"
                            >
                              {detail}
                            </p>
                          ))}
                    </div>
                    <span className="shrink-0 text-body-5 text-neutral-3 tabular-nums">
                      {entry.timeWords}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        ))
      )}
      {history.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="touch"
          className="mt-4 bg-white"
          aria-disabled={history.isFetchingNextPage || undefined}
          onClick={() => {
            if (!history.isFetchingNextPage) void history.fetchNextPage();
          }}
        >
          {history.isFetchingNextPage ? 'Loading…' : 'Show older entries'}
        </Button>
      ) : null}
    </section>
  );
}
