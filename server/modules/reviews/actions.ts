'use server';

import { userAction } from '@/server/action';
import {
  getReviewsPage,
  hideReview,
  publishReview,
  READ_ONLY_WORDS,
  shareMyReview,
} from './service';
import { hideReviewInput, publishReviewInput, reviewsQueryInput, shareReviewInput } from './schema';

/*
 * Review moderation's actions (F14, trimmed): support and admin read the shared reviews and
 * publish or hide them; the demo admin reads and is refused in words. The author's share switch
 * needs only a signed-in customer; the definer function checks the review is theirs.
 */

const moderate = { review: ['moderate'] } as const;

export const reviewsListAction = userAction
  .metadata({ name: 'review.list', rateLimit: 'review.read', permission: moderate, write: false })
  .inputSchema(reviewsQueryInput)
  .action(async ({ parsedInput, ctx }) => getReviewsPage(ctx.actor, parsedInput));

export const publishReviewAction = userAction
  .metadata({
    name: 'review.publish',
    rateLimit: 'review.moderate',
    permission: moderate,
    write: true,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(publishReviewInput)
  .action(async ({ parsedInput, ctx }) => publishReview(ctx.actor, parsedInput));

export const hideReviewAction = userAction
  .metadata({
    name: 'review.hide',
    rateLimit: 'review.moderate',
    permission: moderate,
    write: true,
    demoMessage: READ_ONLY_WORDS,
  })
  .inputSchema(hideReviewInput)
  .action(async ({ parsedInput, ctx }) => hideReview(ctx.actor, parsedInput));

export const shareReviewAction = userAction
  .metadata({ name: 'review.share', rateLimit: 'rating.submit', write: true })
  .inputSchema(shareReviewInput)
  .action(async ({ parsedInput, ctx }) => shareMyReview(ctx.actor, parsedInput));
