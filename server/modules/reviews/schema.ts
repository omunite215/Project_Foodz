import { z } from 'zod';

/*
 * F14's review moderation (trimmed): the shared reviews' tabs, the publish and hide inputs, and
 * the author's share switch. Zod strict; the definer functions re-check every rule.
 */

export const REVIEW_TABS = ['waiting', 'reported', 'published', 'hidden'] as const;
export type ReviewTab = (typeof REVIEW_TABS)[number];

export const HIDE_REASONS = [
  'offensive',
  'personal-details',
  'off-topic',
  'delivery',
  'spam',
  'other',
] as const;
export type HideReason = (typeof HIDE_REASONS)[number];

export const reviewsQueryInput = z
  .object({
    tab: z.enum(REVIEW_TABS).default('waiting'),
    page: z.number().int().min(1).max(1000).default(1),
  })
  .strict();

export const publishReviewInput = z
  .object({
    reviewId: z.uuid(),
    expectedVersion: z.number().int().min(0),
    mode: z.enum(['publish', 'show-again']).default('publish'),
  })
  .strict();

export const hideReviewInput = z
  .object({
    reviewId: z.uuid(),
    expectedVersion: z.number().int().min(0),
    reason: z.enum(HIDE_REASONS),
    /** Shown to the author when the reason is "other" (10 to 300 characters). */
    message: z.string().max(1600).optional(),
    /** Staff only (up to 500 characters). */
    note: z.string().max(2400).optional(),
  })
  .strict();

export const shareReviewInput = z.object({ reviewId: z.uuid(), share: z.boolean() }).strict();

export type ShareState = 'PRIVATE' | 'WAITING' | 'PUBLISHED' | 'NOT_PUBLISHED' | 'WITHDRAWN';

/** A shared review waits at most a day for a decision (the queue sorts by it). */
export const SHARE_DECISION_HOURS = 24;

export interface ReviewRow {
  id: string;
  version: number;
  state: ShareState;
  stars: number;
  comment: string;
  dish: string;
  author: string;
  sharedAt: string | null;
  publishedAt: string | null;
  hiddenReason: HideReason | null;
  hiddenBy: string | null;
  publishedBy: string | null;
  openReports: number;
  /** The review isn't counted (excluded, or its author banned): it can't be published. */
  counted: boolean;
}

export interface ReviewsPage {
  query: { tab: ReviewTab; page: number };
  counts: Record<ReviewTab, number>;
  rows: ReviewRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  readOnly: boolean;
  serverNow: string;
}

export interface ReviewStep {
  version: number;
  notice: string;
}
