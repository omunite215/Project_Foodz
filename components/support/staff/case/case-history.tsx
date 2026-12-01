'use client';

import { CircleDot, type LucideIcon, ShieldBan, UserRoundX } from 'lucide-react';
import { TimelineRow } from '@/components/board/detail/staff-timeline';
import {
  type CaseHistoryEvent,
  type CaseHistoryRow,
  caseHistoryRows,
} from '@/lib/admin/case-history';
import { boardClock } from '@/lib/board/text';
import { eventTimeText, sameStoreDay } from '@/lib/order-text';

/*
 * F11 (design 4.2, A95.1): the case's own history lines under the order's timeline, in F5's
 * timeline look: "Released: Noor Rahman can no longer use staff tools", "Upheld · banned".
 */

const DISCS: Record<CaseHistoryRow['kind'], { icon: LucideIcon; className: string }> = {
  banned: { icon: ShieldBan, className: 'bg-destructive' },
  released: { icon: UserRoundX, className: 'bg-neutral-3' },
  other: { icon: CircleDot, className: 'bg-neutral-3' },
};

export function CaseHistory({
  history,
  now,
  timeZone,
}: {
  history: readonly CaseHistoryEvent[];
  now: Date;
  timeZone: string;
}) {
  const rows = caseHistoryRows(history);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="case-history-heading" className="mt-5 border-t border-neutral-6 pt-4">
      <h3 id="case-history-heading" className="text-body-4 font-semibold text-neutral-1">
        This case
      </h3>
      <ol aria-label="Case history" className="mt-3">
        {rows.map((row, index) => {
          const clock = boardClock(row.at, timeZone);
          const time = sameStoreDay(row.at, now, timeZone)
            ? clock
            : `${eventTimeText(row.at, now, timeZone)}, ${clock}`;
          return (
            <TimelineRow
              key={row.id}
              last={index === rows.length - 1}
              fresh={false}
              row={{
                id: row.id,
                icon: DISCS[row.kind].icon,
                discClassName: DISCS[row.kind].className,
                sentence: row.sentence,
                details: row.details,
                at: row.at,
                time,
              }}
            />
          );
        })}
      </ol>
    </section>
  );
}
