import 'server-only';
import {
  type AttentionFact,
  type AttentionLine,
  type AttentionRole,
  NEW_ORDER_MINUTES,
  shapeAttention,
  SOURCES_FOR,
} from '@/lib/notifications/attention';
import type { UserActor } from '@/server/auth/session';
import { forbidden } from '@/server/errors';
import { logger } from '@/server/logger';
import { getBoard } from '@/server/modules/board/service';
import { getPlacementsNow } from '@/server/modules/campaigns/directory';
import { countToReview } from '@/server/modules/partners/review-service';
import { getSupportBadge, getSupportQueue } from '@/server/modules/support/queue';

/*
 * F17 §9.1: the staff Needs attention card. Each source the role may see is asked in
 * parallel, through its own module's service (each under the actor's own row-level security,
 * so the demo admin gets demo rows only); sources the role can't see are never called. A
 * source that fails or takes longer than 250 ms is listed in `unavailable`, and the page says
 * it couldn't check rather than "Nothing needs attention".
 */

export const SOURCE_TIMEOUT_MS = 250;

type Source = (typeof SOURCES_FOR)[AttentionRole][number];

export interface Attention {
  lines: AttentionLine[];
  more: number;
  unavailable: Source[];
}

const isAttentionRole = (role: string): role is AttentionRole =>
  role === 'support' || role === 'content_editor' || role === 'admin';

async function orders(actor: UserActor, now: Date): Promise<AttentionFact[]> {
  const board = await getBoard(actor, now);
  const cutoff = now.getTime() - NEW_ORDER_MINUTES * 60_000;
  return board.cards
    .filter((card) => card.status === 'PLACED' && Date.parse(card.placedAt) <= cutoff)
    .map((card) => ({
      kind: 'order-new' as const,
      at: card.placedAt,
      name: `Order ${card.number}`,
      href: `/admin/orders/${card.id}`,
    }));
}

async function cases(actor: UserActor, now: Date): Promise<AttentionFact[]> {
  // SUPPORT: overdue cases nobody holds and its own; ADMIN: every open one.
  const scopes = actor.role === 'admin' ? (['anyone'] as const) : (['unassigned', 'me'] as const);
  const [badge, ...queues] = await Promise.all([
    getSupportBadge(actor, now),
    ...scopes.map((who) => getSupportQueue(actor, { tab: 'open', who }, now)),
  ]);
  const urgent: AttentionFact[] = badge.urgent.map((item) => ({
    kind: 'case-urgent',
    at: item.at,
    name: `Case ${item.number}`,
    detail: item.words,
    href: `/admin/support/${item.caseId}`,
  }));
  const seen = new Set<string>();
  const overdue: AttentionFact[] = queues
    .flatMap((queue) => queue.rows)
    .filter((row) => row.due.tone === 'late' && !row.masked && !seen.has(row.caseId))
    .map((row) => {
      seen.add(row.caseId);
      return {
        kind: 'case-overdue' as const,
        at: row.due.at ?? row.sentAt,
        name: `Case ${row.number}`,
        href: `/admin/support/${row.caseId}`,
      };
    });
  return [...urgent, ...overdue];
}

async function partners(actor: UserActor, now: Date): Promise<AttentionFact[]> {
  const { toReview } = await countToReview(actor);
  return toReview > 0
    ? [
        {
          kind: 'partner-applications',
          at: now.toISOString(),
          name: 'Partner applications',
          href: '/admin/partners',
          count: toReview,
        },
      ]
    : [];
}

async function campaigns(actor: UserActor, now: Date): Promise<AttentionFact[]> {
  const placements = await getPlacementsNow(actor, now);
  return placements.cards.flatMap((card) =>
    card.lines
      .filter((line) => line.kind === 'hidden')
      .map((line) => ({
        kind: 'campaign-hidden' as const,
        at: now.toISOString(),
        name: line.title ?? 'A campaign',
        href: `/admin/campaigns/${line.campaignId}`,
      })),
  );
}

const SOURCES: Record<Source, (actor: UserActor, now: Date) => Promise<AttentionFact[]>> = {
  orders,
  cases,
  partners,
  campaigns,
};

/** A source's facts, or null when it threw or passed the time limit. */
async function ask(
  source: Source,
  actor: UserActor,
  now: Date,
  timeoutMs: number,
): Promise<AttentionFact[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([SOURCES[source](actor, now), late]);
  } catch (error) {
    logger.warn({ err: error, source }, 'attention source failed');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function needsAttention(
  actor: UserActor,
  now = new Date(),
  timeoutMs = SOURCE_TIMEOUT_MS,
): Promise<Attention> {
  if (!isAttentionRole(actor.role)) throw forbidden();
  const sources = SOURCES_FOR[actor.role];
  const answers = await Promise.all(sources.map((source) => ask(source, actor, now, timeoutMs)));
  const unavailable = sources.filter((_, index) => answers[index] === null);
  const facts = answers.flatMap((answer) => answer ?? []);
  return { ...shapeAttention(facts, now), unavailable };
}
