/**
 * Errors that are safe to show to the person making the request. Anything else is logged and
 * replaced with a generic message, so internal details never reach the client.
 */
export type AppErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'DEMO_READ_ONLY'
  | 'TWO_FACTOR_REQUIRED'
  | 'REAUTH_REQUIRED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'LIMIT_REACHED'
  | 'OUTSIDE_DELIVERY_AREA'
  | 'RATE_LIMITED'
  | 'INVALID_INPUT'
  | 'UNAVAILABLE'
  // The cart holds more than an online order can (F3 S1.12).
  | 'CART_TOO_BIG'
  // Checkout and orders (F4). Each carries `details` the page needs to explain it.
  | 'EMAIL_NOT_CONFIRMED'
  | 'NOT_A_CUSTOMER'
  | 'STORE_CLOSED'
  | 'SOLD_OUT'
  | 'OUTSIDE_AREA'
  | 'PROMO_REFUSED'
  | 'PRICE_CHANGED'
  | 'CASH_LIMIT'
  | 'UNPAID_ORDER'
  | 'LIKELY_DUPLICATE'
  | 'CARD_PAUSED'
  | 'STRIPE_NOT_CONFIGURED'
  | 'KITCHEN_STARTED'
  | 'PAYMENT_IN_PROGRESS'
  | 'ORDER_NOT_PAYABLE'
  // The staff order board (F5). `details` per code: BoardRefusalDetails in board/schema.ts.
  | 'ORDER_CHANGED'
  | 'INVALID_STATE'
  | 'UNDO_NOT_ALLOWED'
  | 'STEP_UP_REQUIRED'
  | 'STEP_UP_INVALID'
  | 'STEP_UP_LOCKED'
  // Partner applications and the partner app (F6). `details`: PartnerRefusalDetails in
  // partners/schema.ts.
  | 'REAPPLY_LATER'
  | 'APPLICATION_EXISTS'
  | 'APPLICATION_DECIDED'
  | 'UPLOAD_NOT_READY'
  | 'NOT_APPROVED'
  | 'PARTNER_SUSPENDED'
  | 'PARTNER_ONLINE'
  | 'NOT_ONLINE'
  | 'OTHER_DEVICE'
  | 'DEMO_SIMULATED_LOCATION'
  | 'LOW_ACCURACY'
  | 'STALE_POINT'
  | 'FUTURE_POINT'
  // Staff review of partner applications (F6). `details`: ReviewRefusalDetails in
  // partners/review-schema.ts.
  | 'APPLICATION_CHANGED'
  | 'APPLICATION_GONE'
  | 'ALREADY_SENT_BACK'
  | 'ID_EXPIRED'
  | 'ACCOUNT_BANNED'
  | 'IMAGE_NOT_READY'
  | 'FLAGS_NOT_CHECKED'
  | 'DEMO_PARTNER'
  | 'FILES_DELETED'
  // Dispatch and offers (F7). `details`: DispatchRefusalDetails in delivery/schema.ts.
  | 'OFFER_GONE'
  | 'NOT_OFFERABLE'
  | 'PARTNER_BUSY'
  | 'DELIVERY_CHANGED'
  | 'COURIER_UNAVAILABLE'
  | 'NOT_ASSIGNED'
  | 'GIVE_BACK_CLOSED'
  | 'DEMO_POOL'
  | 'PRACTICE_OPEN'
  | 'ORDER_NOT_READY'
  | 'CONFIRM_NOT_ALLOWED'
  | 'DEMO_RUN_BUSY'
  | 'DEMO_RUN_LIMIT'
  // F9: ratings and the earnings ledger.
  | 'RATING_NOT_OPEN'
  | 'RATING_CHANGED'
  | 'LEDGER_CHANGED'
  | 'BALANCE_NOT_SETTLED'
  // F10: support. `details`: SupportRefusalDetails in support/schema.ts.
  | 'HELP_WINDOW_CLOSED'
  | 'HELP_NOT_OFFERED'
  | 'HELP_ALREADY_REQUESTED'
  | 'ORDER_DISPUTED'
  | 'CASE_CHANGED'
  | 'CASE_HELD'
  | 'MONEY_CHANGED'
  | 'LIMIT_SUPPORT_REFUND'
  | 'CREDIT_NOT_REMOVABLE'
  // F11: users and bans. `details`: UsersRefusalDetails in users/service.ts.
  | 'CANNOT_BAN_SELF'
  | 'STAFF_NEEDS_ADMIN'
  | 'LIFT_NEEDS_ADMIN'
  | 'LAST_ADMIN'
  | 'DEMO_ACCOUNT'
  | 'ALREADY_BANNED'
  | 'NOT_BANNED'
  | 'STALE_VERSION'
  | 'BAN_PREVIEW_CHANGED'
  | 'UNDO_WINDOW_OVER'
  | 'COURIER_BUSY'
  | 'ROLE_CHANGE_REFUSED'
  | 'PASSWORD_REQUIRED'
  | 'STAFF_TWO_FACTOR_REQUIRED'
  | 'PARTNER_UNAVAILABLE'
  // F12: campaigns and coupons. `details`: CampaignRefusalDetails in campaigns/schema.ts and
  // CouponRefusalDetails in coupons/schema.ts.
  | 'CAMPAIGN_ALREADY_LIVE'
  | 'CAMPAIGN_ENDED'
  | 'CAMPAIGN_WAS_LIVE'
  | 'CAMPAIGN_NOT_DRAFT'
  | 'OVERLAP_CHANGED'
  | 'CODE_TAKEN'
  | 'CODE_LOCKED_AFTER_USE'
  | 'LIMIT_BELOW_USES'
  | 'COUPON_IN_USE'
  | 'COUPON_ENDED'
  | 'STORE_CREDIT_READ_ONLY'
  // F16: the overview. `details`: RangeRefusal in lib/analytics/sections.ts.
  | 'RANGE_INVALID'
  | 'RANGE_TOO_LONG'
  | 'RANGE_BEFORE_FIGURES'
  | 'SECTION_NOT_ALLOWED'
  | 'READ_TOO_SLOW'
  // F17: a notification setting that reads "Always" or "Not sent".
  | 'SETTING_LOCKED'
  // F12.5: the menu admin. `details`: DishRefusalDetails in dishes/schema.ts.
  | 'PRICE_NOT_ALLOWED'
  | 'FIELD_NOT_ALLOWED'
  | 'PRICE_CHECK_NEEDED'
  | 'NOT_READY'
  | 'KITCHEN_ANSWER_NEEDED'
  | 'SOLD_OUT_CONFIRM_NEEDED'
  | 'IMPACT_CHANGED'
  | 'STALE_ORDER'
  | 'DISH_WAS_ORDERED'
  | 'DISH_IN_CAMPAIGN'
  | 'DISH_NOT_ON_MENU'
  | 'MENU_FULL'
  // F13: the blog.
  | 'DOCUMENT_INVALID'
  | 'DOCUMENT_TOO_LONG'
  | 'LINK_NOT_ALLOWED'
  | 'NOT_READY_TO_PUBLISH'
  | 'POST_WAS_PUBLISHED'
  | 'POST_NOT_PUBLISHED'
  | 'TAG_LIMIT'
  | 'TAG_LAST_ON_POST'
  | 'RENAME_CONFIRM_NEEDED'
  // F15: site content. `details.problems` lists every publish stop.
  | 'ADMIN_ONLY'
  | 'NOTHING_TO_PUBLISH'
  | 'FIELD_REQUIRED'
  | 'FIELD_TOO_SHORT'
  | 'FIELD_TOO_LONG'
  | 'PHONE_INVALID'
  | 'EMAIL_INVALID'
  | 'FAQ_QUESTION_UNANSWERED'
  | 'FAQ_QUESTION_REPEATED'
  | 'FAQ_TOO_MANY_QUESTIONS'
  | 'PICTURE_DESCRIPTION_REQUIRED'
  | 'PICTURE_CREDIT_REQUIRED'
  | 'PICTURE_NOT_READY'
  | 'PICTURE_TOO_SMALL'
  | 'CONTENT_UNAVAILABLE'
  // F14: the contact form, the inbox and review moderation. `details` per code in
  // contact/schema.ts and reviews/schema.ts.
  | 'MESSAGE_INVALID'
  | 'MESSAGE_CLOSED'
  | 'MESSAGE_IN_SPAM'
  | 'NOT_HOLDER'
  | 'ALREADY_TAKEN'
  | 'CONVERSATION_TOO_LONG'
  | 'REPLY_ALREADY_SENT'
  | 'REVIEW_NOT_SHAREABLE'
  | 'REVIEW_NOT_SHARED'
  | 'REVIEW_NOT_COUNTED'
  | 'REVIEW_AUTHOR_BANNED'
  | 'REVIEW_CHANGED'
  | 'REPORT_NOT_ALLOWED'
  | 'REPORT_DUPLICATE'
  // Sign-in and account flows.
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_SUSPENDED'
  | 'CAPTCHA_REQUIRED'
  | 'CAPTCHA_FAILED'
  | 'CAPTCHA_UNAVAILABLE'
  | 'LINK_EXPIRED'
  | 'SIGN_IN_EXPIRED'
  // F18: the audit log's export and the store settings.
  | 'STORE_PAUSED'
  | 'EXPORT_TOO_BIG'
  | 'MOVE_TOO_FAR'
  | 'MOVE_WHILE_OPEN'
  | 'CONFIRM_REQUIRED';

export interface AppErrorOptions {
  fieldErrors?: Record<string, string[]>;
  /** How long until the caller may try again (rate limits). */
  retryAfterSeconds?: number;
  /** Extra values the client needs to explain the error (numbers and enum values, never secrets). */
  details?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly fieldErrors?: Record<string, string[]>;
  readonly retryAfterSeconds?: number;
  readonly details?: Record<string, unknown>;

  constructor(
    readonly code: AppErrorCode,
    message: string,
    readonly status: number,
    options: AppErrorOptions = {},
  ) {
    super(message);
    this.name = 'AppError';
    this.fieldErrors = options.fieldErrors;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.details = options.details;
  }

  /** The shape sent to the browser. */
  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.fieldErrors && { fieldErrors: this.fieldErrors }),
      ...(this.retryAfterSeconds !== undefined && { retryAfterSeconds: this.retryAfterSeconds }),
      ...(this.details && { details: this.details }),
    };
  }
}

export const unauthenticated = () =>
  new AppError('UNAUTHENTICATED', 'Please sign in to continue.', 401);
export const forbidden = (message = 'You do not have access to this.') =>
  new AppError('FORBIDDEN', message, 403);
export const demoReadOnly = (message = "Demo accounts can't change this.") =>
  new AppError('DEMO_READ_ONLY', message, 403);
export const twoFactorRequired = () =>
  new AppError('TWO_FACTOR_REQUIRED', 'Set up two-factor sign-in to use staff tools.', 403);
export const reauthRequired = (details?: Record<string, unknown>) =>
  new AppError('REAUTH_REQUIRED', "Confirm it's you to continue.", 403, { details });
export const notFound = (what = 'That item') =>
  new AppError('NOT_FOUND', `${what} could not be found.`, 404);
export const conflict = (message: string) => new AppError('CONFLICT', message, 409);
export const limitReached = (message: string) => new AppError('LIMIT_REACHED', message, 409);
export const rateLimited = (
  message = 'Too many attempts. Please wait a moment and try again.',
  retryAfterSeconds?: number,
) => new AppError('RATE_LIMITED', message, 429, { retryAfterSeconds });
export const invalidInput = (message: string, fieldErrors?: Record<string, string[]>) =>
  new AppError('INVALID_INPUT', message, 422, { fieldErrors });
export const unavailable = (
  message = "This isn't available right now. Please try again in a minute.",
) => new AppError('UNAVAILABLE', message, 503);
