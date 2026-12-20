import 'server-only';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { runAs, type DbContext } from '@/server/db/context';
import { AppError, demoReadOnly, forbidden, invalidInput, notFound } from '@/server/errors';
import { audit } from '@/server/modules/audit/service';
import { cleanText, codePoints } from '@/server/modules/promotions/text-input';
import { cleanBody } from '@/server/modules/contact/rules';
import * as repo from './repo';
import {
  HIDE_REASONS,
  hideReviewInput,
  publishReviewInput,
  type ReviewRow,
  type ReviewsPage,
  type ReviewStep,
  reviewsQueryInput,
  SHARE_DECISION_HOURS,
  type ShareState,
  shareReviewInput,
} from './schema';

/*
 * F14's review moderation (trimmed to the staff side and the author's share switch): a customer
 * shares a dish review's words, support or an admin publishes or hides them. Every write is one
 * definer function that re-checks role, demo, state and version; the service words refusals
 * and audits staff steps in the same transaction (never the review's words).
 */

export const READ_ONLY_WORDS = 'Read-only in the demo';
export const PAGE_SIZE = 25;

function authorize(actor: UserActor, write: boolean) {
  if (!can(actor.role, { review: ['moderate'] })) throw forbidden();
  if (write && actor.isDemo) throw demoReadOnly(READ_ONLY_WORDS);
}

const SHARE_STATES: readonly ShareState[] = [
  'PRIVATE',
  'WAITING',
  'PUBLISHED',
  'NOT_PUBLISHED',
  'WITHDRAWN',
];
const stateOf = (value: string): ShareState =>
  SHARE_STATES.find((known) => known === value) ?? 'PRIVATE';
const reasonOf = (value: string | null) => HIDE_REASONS.find((known) => known === value) ?? null;
const textOf = (value: unknown) => (typeof value === 'string' ? value : null);

/** The demo admin never sees a real staff member's name (as F12.5 and F13 mask them). */
function rowOf(record: repo.ReviewRecord, demo: boolean): ReviewRow {
  return {
    id: record.id,
    version: record.share_version,
    state: stateOf(record.share_state),
    stars: record.rating,
    comment: record.comment ?? '',
    dish: record.dish,
    author: record.author ?? 'A customer',
    sharedAt: record.shared_at?.toISOString() ?? null,
    publishedAt: record.published_at?.toISOString() ?? null,
    hiddenReason: reasonOf(record.hidden_reason),
    hiddenBy: demo ? null : record.hidden_by_name,
    publishedBy: demo ? null : record.published_by_name,
    openReports: record.open_reports,
    counted: record.status === 'PUBLISHED' && !record.author_banned,
  };
}

export async function getReviewsPage(actor: UserActor, rawQuery: unknown): Promise<ReviewsPage> {
  authorize(actor, false);
  const query = reviewsQueryInput.parse(rawQuery);
  const { list, counts } = await runAs(actor, async (ctx) => {
    const found = await repo.listShared(ctx, { ...query, pageSize: PAGE_SIZE });
    const tabCounts = await repo.countTabs(ctx);
    return { list: found, counts: tabCounts };
  });
  return {
    query,
    counts,
    rows: list.rows.map((record) => rowOf(record, actor.isDemo)),
    total: list.total,
    page: query.page,
    pageSize: PAGE_SIZE,
    pageCount: Math.max(1, Math.ceil(list.total / PAGE_SIZE)),
    readOnly: actor.isDemo,
    serverNow: new Date().toISOString(),
  };
}

function refuse(result: repo.Outcome): never {
  switch (result.outcome) {
    case 'forbidden':
      throw forbidden();
    case 'not-found':
      throw notFound('That review');
    case 'not-shared':
      throw new AppError('REVIEW_NOT_SHARED', 'The author stopped sharing this review.', 409);
    case 'author-banned':
      throw new AppError(
        'REVIEW_AUTHOR_BANNED',
        "The author's account is banned, so the review can't be published.",
        409,
      );
    case 'not-counted':
      throw new AppError(
        'REVIEW_NOT_COUNTED',
        "This review isn't counted in the dish's rating, so it can't be published.",
        409,
      );
    case 'changed':
      throw new AppError(
        'REVIEW_CHANGED',
        'The author changed this review a moment ago. Read it again before you decide.',
        409,
        { details: { latestVersion: result.latestVersion ?? null } },
      );
    case 'stale':
      throw new AppError(
        'STALE_VERSION',
        `${textOf(result.by) ?? 'Someone'} decided on this review a moment ago.`,
        409,
        { details: { latestVersion: result.latestVersion ?? null } },
      );
    case 'invalid':
      throw invalidInput('Check what you wrote.');
    case 'invalid-state':
    default:
      throw new AppError(
        'INVALID_STATE',
        'This review changed. Reload to see where it stands.',
        409,
      );
  }
}

export async function publishReview(actor: UserActor, rawInput: unknown): Promise<ReviewStep> {
  authorize(actor, true);
  const input = publishReviewInput.parse(rawInput);
  return runAs(actor, async (ctx) => {
    const result = await repo.publish(ctx, input.reviewId, input.mode, input.expectedVersion);
    if (result.outcome !== 'ok') refuse(result);
    await audit(ctx, {
      action: input.mode === 'publish' ? 'review.published' : 'review.shown-again',
      targetType: 'review',
      targetId: input.reviewId,
    });
    return {
      version: Number(result.version),
      notice: input.mode === 'publish' ? 'Published on the dish page.' : 'Shown again.',
    };
  });
}

export async function hideReview(actor: UserActor, rawInput: unknown): Promise<ReviewStep> {
  authorize(actor, true);
  const input = hideReviewInput.parse(rawInput);
  const message = input.reason === 'other' ? cleanBody(input.message ?? '') : null;
  if (message !== null && (codePoints(message) < 10 || codePoints(message) > 300)) {
    const words = 'Tell the author why in 10 to 300 characters.';
    throw invalidInput(words, { message: [words] });
  }
  const note = cleanText(input.note ?? '') || null;
  if (note && codePoints(note) > 500) {
    const words = 'Notes can be up to 500 characters.';
    throw invalidInput(words, { note: [words] });
  }
  return runAs(actor, async (ctx) => {
    const result = await repo.hide(ctx, {
      id: input.reviewId,
      expected: input.expectedVersion,
      reason: input.reason,
      message,
      note,
    });
    if (result.outcome !== 'ok') refuse(result);
    await audit(ctx, {
      action: 'review.hidden',
      targetType: 'review',
      targetId: input.reviewId,
      data: { reason: input.reason },
    });
    return { version: Number(result.version), notice: 'Hidden from the dish page.' };
  });
}

/** The author's share answer inside the caller's transaction (the rating card's send, F19 1.4). */
export function authorShareIn(ctx: DbContext, reviewId: string, share: boolean, dueAt: Date) {
  return repo.authorSync(ctx, reviewId, share, dueAt);
}

/**
 * The author shares a review's words for the dish page, or stops sharing them (U16). Demo
 * customers, DEMO reviews and reviews written before sharing existed are refused in words.
 */
export async function shareMyReview(
  actor: UserActor,
  rawInput: unknown,
): Promise<{ state: ShareState; version: number }> {
  const input = shareReviewInput.parse(rawInput);
  if (!can(actor.role, { review: ['create'] })) throw forbidden();
  const due = new Date(Date.now() + SHARE_DECISION_HOURS * 3_600_000);
  const result = await runAs(actor, (ctx) =>
    repo.authorSync(ctx, input.reviewId, input.share, due),
  );
  if (result.outcome === 'not-shareable' || result.outcome === 'not-open') {
    throw new AppError(
      'REVIEW_NOT_SHAREABLE',
      result.outcome === 'not-open'
        ? 'Reviews can be shared for 7 days after the delivery.'
        : "This review can't be shared.",
      409,
    );
  }
  if (result.outcome !== 'ok') refuse(result);
  return { state: stateOf(textOf(result.state) ?? 'PRIVATE'), version: Number(result.version) };
}
