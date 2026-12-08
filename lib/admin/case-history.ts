import type { CaseStatus } from '@/server/modules/support/schema';
import { STATUS_CHIPS } from './support-text';

/*
 * F11's lines on F10's case page: a report upheld with a ban reads "Upheld · banned" in the
 * header (A92.1, design 3.3), and the case's own history lines ("Released: Noor Rahman can no
 * longer use staff tools", A95.1) join the timeline card. The server words them
 * (`caseEventWords`); F10's own events carry no words and stay off.
 */

export interface CaseHistoryEvent {
  at: string;
  type: string;
  byName: string | null;
  words: string | null;
}

export interface CaseHistoryRow {
  id: string;
  kind: 'banned' | 'released' | 'other';
  sentence: string;
  details: string | null;
  at: string;
}

/** The header's status chip: "Upheld · banned" once the report's ban is recorded. */
export function caseStatusChipText(
  status: CaseStatus,
  history: readonly Pick<CaseHistoryEvent, 'type'>[],
): string {
  if (status === 'UPHELD' && history.some((event) => event.type === 'banned')) {
    return 'Upheld · banned';
  }
  return STATUS_CHIPS[status];
}

/** The case's worded history lines, oldest first like the timeline above them. */
export function caseHistoryRows(history: readonly CaseHistoryEvent[]): CaseHistoryRow[] {
  return history.flatMap((event, index) =>
    event.words
      ? [
          {
            id: `${event.type}-${event.at}-${index}`,
            kind: event.type === 'banned' || event.type === 'released' ? event.type : 'other',
            sentence: event.words,
            // Who did it; a release by the system names nobody.
            details: event.type === 'banned' && event.byName ? `By ${event.byName}` : null,
            at: event.at,
          },
        ]
      : [],
  );
}
