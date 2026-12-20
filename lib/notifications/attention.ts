/*
 * F17 §9.1: the staff "Needs attention" card, worked out live and never stored. Pure: the
 * service hands in facts from each source the role may see, and this orders, groups and caps
 * them. Urgent cases stay one line each; several of any other kind become one line with a count
 * and the oldest named. At most 20 lines; the rest are counted in `more`.
 */

export type AttentionKind =
  | 'case-urgent'
  | 'order-new'
  | 'case-overdue'
  | 'partner-applications'
  | 'campaign-hidden';

export type AttentionRole = 'support' | 'content_editor' | 'admin';

export interface AttentionFact {
  kind: AttentionKind;
  /** When it started needing attention (ISO). */
  at: string;
  /** "Order 1042", "Case 12", a campaign's title; never a customer's details. */
  name: string;
  /** Extra words for a single line (a case's reason, why a campaign is hidden). */
  detail?: string;
  href: string;
  /** A source that only counts (applications): how many this fact stands for. */
  count?: number;
}

export interface AttentionLine {
  kind: AttentionKind;
  count: number;
  words: string;
  href: string;
  at: string;
}

export const MAX_LINES = 20;
/** An order counts as waiting once it has sat in New this long. */
export const NEW_ORDER_MINUTES = 10;

/** Which sources a role may see; the others are never asked (A241.4). */
export const SOURCES_FOR: Record<
  AttentionRole,
  readonly ('orders' | 'cases' | 'partners' | 'campaigns')[]
> = {
  support: ['orders', 'cases', 'partners'],
  content_editor: ['campaigns'],
  admin: ['orders', 'cases', 'partners', 'campaigns'],
};

const ORDER: Record<AttentionKind, number> = {
  'case-urgent': 0,
  'order-new': 1,
  'case-overdue': 2,
  'partner-applications': 3,
  'campaign-hidden': 4,
};

const KIND_ORDER: readonly AttentionKind[] = [
  'case-urgent',
  'order-new',
  'case-overdue',
  'partner-applications',
  'campaign-hidden',
];

const GROUPED = new Set<AttentionKind>([
  'order-new',
  'case-overdue',
  'partner-applications',
  'campaign-hidden',
]);

const minutesSince = (at: string, now: Date) =>
  Math.max(0, Math.floor((now.getTime() - Date.parse(at)) / 60_000));

function waited(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

function wordsFor(kind: AttentionKind, oldest: AttentionFact, count: number, now: Date): string {
  switch (kind) {
    case 'case-urgent':
      return oldest.detail ? `Urgent: ${oldest.detail}` : `Urgent: ${oldest.name}`;
    case 'order-new': {
      const wait = waited(minutesSince(oldest.at, now));
      return count === 1
        ? `${oldest.name} has waited in New for ${wait}`
        : `${count} orders waiting in New, the oldest ${oldest.name} for ${wait}`;
    }
    case 'case-overdue':
      return count === 1
        ? `${oldest.name} is past its due time`
        : `${count} cases past their due time, the oldest ${oldest.name}`;
    case 'partner-applications':
      return `${count} partner ${plural(count, 'application', 'applications')} to review`;
    default:
      return count === 1
        ? `${oldest.name} is live but hidden${oldest.detail ? `: ${oldest.detail}` : ''}`
        : `${count} live campaigns are hidden, the first ${oldest.name}`;
  }
}

export function shapeAttention(
  facts: readonly AttentionFact[],
  now: Date,
): { lines: AttentionLine[]; more: number } {
  const sorted = facts.toSorted(
    (a, b) => ORDER[a.kind] - ORDER[b.kind] || Date.parse(a.at) - Date.parse(b.at),
  );
  const lines: AttentionLine[] = [];
  for (const kind of KIND_ORDER) {
    const ofKind = sorted.filter((fact) => fact.kind === kind);
    const oldest = ofKind[0];
    if (!oldest) continue;
    if (GROUPED.has(kind)) {
      const count = ofKind.reduce((sum, fact) => sum + (fact.count ?? 1), 0);
      if (count === 0) continue;
      lines.push({
        kind,
        count,
        words: wordsFor(kind, oldest, count, now),
        href: oldest.href,
        at: oldest.at,
      });
    } else {
      for (const fact of ofKind) {
        lines.push({
          kind,
          count: 1,
          words: wordsFor(kind, fact, 1, now),
          href: fact.href,
          at: fact.at,
        });
      }
    }
  }
  return { lines: lines.slice(0, MAX_LINES), more: Math.max(0, lines.length - MAX_LINES) };
}
