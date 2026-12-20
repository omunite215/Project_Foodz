import 'server-only';
import { createHash } from 'node:crypto';
import { RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import { networkOf } from '@/server/client-ip';
import { AppError, rateLimited, unavailable } from '@/server/errors';
import { logger } from '@/server/logger';
import { redis, waitUntilReady } from '@/server/redis';

interface Policy {
  points: number;
  /** Window in seconds. */
  duration: number;
  /** Once over the limit, refuse for this long (seconds) instead of until the window ends. */
  blockDuration?: number;
  /**
   * Guards against guessing: refuse when the limiter itself is down. Everything else fails open
   * so a cache outage does not take the site down.
   */
  failClosed?: boolean;
  /** Shown with the real wait, e.g. "Try again in {wait}." */
  message?: string;
  /** Shown when a fail-closed limiter is down. */
  unavailableMessage?: string;
}

const SIGN_IN_UNAVAILABLE = "We can't sign you in right now. Please try again in a minute.";
const PROMO_UNAVAILABLE =
  "We can't check promo codes right now. Your cart is fine. Try the code again in a minute.";
const TOO_MANY_CODES = 'Too many codes tried. You can try again in {wait}.';

/** Requests allowed per window, keyed by caller (user id, email hash or IP). */
export const POLICIES = {
  // Failed sign-ins only (successes are refunded); per email and per network.
  'auth.sign-in.email': {
    points: 5,
    duration: 60,
    blockDuration: 300,
    failClosed: true,
    message: 'Too many attempts. Try again in {wait}, or reset your password.',
    unavailableMessage: SIGN_IN_UNAVAILABLE,
  },
  'auth.sign-in.ip': {
    points: 20,
    duration: 60,
    blockDuration: 300,
    failClosed: true,
    message: 'Too many attempts. Try again in {wait}, or reset your password.',
    unavailableMessage: SIGN_IN_UNAVAILABLE,
  },
  // Accepted sign-ups; rejected passwords are refunded. The hard cap counts everything.
  'auth.sign-up': {
    points: 3,
    duration: 600,
    message: 'Too many sign-ups from this network. Try again in {wait}.',
  },
  'auth.sign-up.any': {
    points: 10,
    duration: 600,
    message: 'Too many sign-ups from this network. Try again in {wait}.',
  },
  'auth.password-reset.email': {
    points: 3,
    duration: 900,
    failClosed: true,
    message: 'Too many reset requests. Try again in {wait}.',
  },
  'auth.password-reset.ip': {
    points: 10,
    duration: 900,
    failClosed: true,
    message: 'Too many reset requests. Try again in {wait}.',
  },
  'auth.reset-password': {
    points: 5,
    duration: 900,
    failClosed: true,
    message: 'Too many attempts. Try again in {wait}.',
  },
  'auth.verify-email.cooldown': {
    points: 1,
    duration: 60,
    message: 'You can resend in {wait}.',
  },
  'auth.verify-email': {
    points: 5,
    duration: 3600,
    message: "You've asked for several links. You can send another in {wait}.",
  },
  'auth.change-email': {
    points: 5,
    duration: 3600,
    message: 'Too many email changes. Try again in {wait}.',
  },
  // Wrong current passwords only.
  'auth.change-password': {
    points: 5,
    duration: 900,
    failClosed: true,
    message: 'Too many attempts. Try again in {wait}.',
  },
  'auth.two-factor': {
    points: 10,
    duration: 300,
    failClosed: true,
    message: 'Too many wrong codes. Try again in {wait}.',
    unavailableMessage: SIGN_IN_UNAVAILABLE,
  },
  'auth.default': { points: 60, duration: 60 },
  // F19 D5: "Try the demo" presses, per network (local and CI only).
  'auth.demo-sign-in': {
    points: 10,
    duration: 60,
    message: "You've tried the demo several times in a minute. Try again in {wait}.",
  },
  // "Someone tried to sign up with your email": at most one per address per hour.
  'email.account-exists': { points: 1, duration: 3600 },
  // Promo codes that don't exist (or aren't the caller's), per account and per network (F3 B5).
  // Codes that exist give the point back, so typing a real code live never counts.
  'coupon.miss.user': {
    points: 10,
    duration: 900,
    blockDuration: 600,
    failClosed: true,
    message: TOO_MANY_CODES,
    unavailableMessage: PROMO_UNAVAILABLE,
  },
  'coupon.miss.ip': {
    points: 30,
    duration: 900,
    blockDuration: 600,
    failClosed: true,
    message: TOO_MANY_CODES,
    unavailableMessage: PROMO_UNAVAILABLE,
  },
  // Cart price breakdowns: on open, after each change (debounced), on return to the tab, once
  // a minute, and two at once to compare codes.
  'cart.quote': {
    points: 120,
    duration: 60,
    message: "You're updating your cart very fast. Try again in {wait}.",
  },
  'favorites.write': {
    points: 60,
    duration: 60,
    message: "You're changing favorites very fast. Try again in {wait}.",
  },
  'favorites.read': { points: 120, duration: 60 },
  // Placing orders (F4 B11): per account and per network. A refused press counts too.
  'order.place.user': {
    points: 10,
    duration: 3600,
    message: "You've tried to order several times in a short while. You can try again in {wait}.",
  },
  'order.place.ip': {
    points: 30,
    duration: 3600,
    message: "You've tried to order several times in a short while. You can try again in {wait}.",
  },
  // Declined card payments, against card testing: the 5th decline in an hour on an account (the
  // 20th on a network) pauses card payment for an hour; cash keeps working. A limiter blocks
  // once it goes past its points, so each is one below the decline that pauses. Counted once per
  // failed payment, never per press.
  'payment.decline.user': { points: 4, duration: 3600, blockDuration: 3600 },
  'payment.decline.ip': { points: 19, duration: 3600, blockDuration: 3600 },
  // The order page polls this every 2 seconds for up to a minute while a payment is confirmed.
  'order.status': {
    points: 120,
    duration: 60,
    message: "You're checking very fast. Try again in {wait}.",
  },
  'order.read': { points: 120, duration: 60 },
  'order.cancel': {
    points: 10,
    duration: 3600,
    message: "You've cancelled several times in a short while. Try again in {wait}.",
  },
  'order.pay': {
    points: 20,
    duration: 600,
    message: "You've tried to pay several times in a short while. Try again in {wait}.",
  },
  'cards.read': { points: 60, duration: 60 },
  'cards.write': {
    points: 20,
    duration: 600,
    message: "You're changing saved cards very fast. Try again in {wait}.",
  },
  // Stripe's own calls to the webhook, per network. Generous: Stripe retries in bursts.
  'webhook.stripe': { points: 600, duration: 60 },
  // Price and availability re-checks before adding to the cart; about one per add.
  'menu.check': { points: 60, duration: 60 },
  // The staff order board (F5 B8), per account. Reads cover the snapshot, refetched cards, the
  // dish list and the detail; the board updates moves from events and refetches only new
  // orders, orders that left, and money changes.
  'board.read': { points: 120, duration: 60 },
  'order.find': {
    points: 60,
    duration: 60,
    message: 'Too many searches. Try again in {wait}.',
  },
  'order.move': {
    points: 120,
    duration: 60,
    message: "You're moving orders very fast. Try again in {wait}.",
  },
  'order.undo': { points: 60, duration: 60 },
  'order.move-back': {
    points: 30,
    duration: 3600,
    message: "You've moved orders back many times this hour. Try again in {wait}.",
  },
  // A6.6: the 21st refusal in an hour is refused (an alert goes at the 6th).
  'order.refuse': {
    points: 20,
    duration: 3600,
    message: "You've refused 20 orders this hour. Ask an admin to take over.",
  },
  // A7.11: the 31st staff cancellation in an hour is refused (an alert goes at the 11th).
  'order.staff-cancel': {
    points: 30,
    duration: 3600,
    message: "You've cancelled 30 orders this hour. Ask an admin to take over.",
  },
  'order.handover': {
    points: 30,
    duration: 3600,
    message: "You've marked many hand-overs this hour. Try again in {wait}.",
  },
  // "Order again" on the order page and the orders list (S7.5).
  'order.reorder': { points: 30, duration: 60 },
  // "86 it" from the board (KITCHEN, ADMIN).
  'menu.availability': {
    points: 60,
    duration: 3600,
    message: "You've changed dish availability many times this hour. Try again in {wait}.",
  },
  // Step-up codes before giving money back (A7.10); the two-factor lockout also applies.
  'staff.step-up': {
    points: 10,
    duration: 600,
    failClosed: true,
    message: 'Too many wrong codes. Try again in {wait}.',
    unavailableMessage: "We can't check codes right now. Please try again in a minute.",
  },
  // F14 (§12): the contact form. The wrapper's flood guard is per IP; the service counts the
  // sender's network (`net:<hash>`), address and the whole site, and words every refusal itself
  // with the store phone.
  'contact.page': { points: 30, duration: 600 },
  'contact.submit': { points: 3, duration: 600 },
  'contact.submit-day': { points: 20, duration: 86_400 },
  'contact.submit-address': { points: 5, duration: 86_400 },
  'contact.submit-site': { points: 300, duration: 3600 },
  // The inbox and review moderation, per staff account.
  'contact.read': { points: 300, duration: 3600 },
  'contact.write': {
    points: 300,
    duration: 3600,
    message: "You've made a lot of changes this hour. Try again at {at}.",
  },
  'contact.reply': {
    points: 120,
    duration: 3600,
    message: "You've sent a lot of replies this hour. Try again at {at}.",
  },
  'review.read': { points: 300, duration: 3600 },
  'review.moderate': {
    points: 300,
    duration: 3600,
    message: "You've moderated a lot of reviews this hour. Try again at {at}.",
  },
  'review.report': {
    points: 10,
    duration: 86_400,
    message: "You've sent a lot of reports today. Try again tomorrow.",
  },
  'support.create': { points: 5, duration: 3600 },
  'delivery.otp': { points: 5, duration: 900, failClosed: true },
  // The partner app (F6 B13), per account. Locations: one request every 2 seconds, no lockout.
  'partner.location': { points: 1, duration: 2 },
  'partner.apply': {
    points: 5,
    duration: 3600,
    message: "You've tried to send this several times. Try again in {wait}.",
  },
  'partner.application-edit': {
    points: 20,
    duration: 3600,
    message: "You've changed your application many times this hour. Try again in {wait}.",
  },
  'partner.withdraw': { points: 5, duration: 3600 },
  'partner.availability': {
    points: 30,
    duration: 600,
    message: "You've switched on and off a lot. Try again in {wait}.",
  },
  'partner.me': { points: 60, duration: 60 },
  // Staff review of applications (F6 B30), per account. Alerts: the 6th suspension and the
  // 31st approval in an hour, ID images of more than 50 partners in an hour.
  'partner.review-read': { points: 120, duration: 60 },
  'partner.document-link': {
    points: 60,
    duration: 60,
    message: 'Too many image links. Try again in {wait}.',
  },
  'partner.decide': {
    points: 120,
    duration: 3600,
    message: "You've made a lot of decisions in the last hour. Try again in {wait}.",
  },
  'partner.suspend': {
    points: 20,
    duration: 3600,
    message: "You've suspended 20 partners this hour. Ask an admin to take over.",
  },
  'partner.reinstate': {
    points: 20,
    duration: 3600,
    message: "You've reinstated 20 partners this hour. Try again in {wait}.",
  },
  // F11 (Y5). The 21st ban in an hour is stopped in the database, which holds when this is down.
  'user.read': { points: 120, duration: 60 },
  'user.search': {
    points: 300,
    duration: 3600,
    message: "You've searched a lot this hour. Try again in {wait}.",
  },
  'user.ban': {
    points: 60,
    duration: 3600,
    message: "You've banned a lot of accounts this hour. Ask an admin to take over.",
  },
  'user.undo': {
    points: 30,
    duration: 3600,
    message: "You've undone a lot of bans this hour. Try again in {wait}.",
  },
  'user.unban': {
    points: 30,
    duration: 3600,
    message: "You've lifted a lot of bans this hour. Try again in {wait}.",
  },
  'user.ban-change': {
    points: 30,
    duration: 3600,
    message: "You've changed a lot of bans this hour. Try again in {wait}.",
  },
  'user.sign-out-all': {
    points: 30,
    duration: 3600,
    message: "You've signed out a lot of accounts this hour. Try again in {wait}.",
  },
  'user.role-change': {
    points: 10,
    duration: 3600,
    message: "You've changed a lot of roles this hour. Try again in {wait}.",
  },
  'auth.ban-screen': { points: 10, duration: 60 },
  'account.two-factor-password': {
    points: 5,
    duration: 300,
    blockDuration: 300,
    message: 'Too many attempts. Try again in 5 minutes.',
  },
  'account.two-factor-code': {
    points: 5,
    duration: 900,
    blockDuration: 900,
    message: 'Too many wrong codes. Try again in 15 minutes.',
  },
  // Dispatch (F7 B8). Partner routes per account; practice offers per session.
  'partner.offer-answer': { points: 30, duration: 60 },
  'partner.offer-current': { points: 30, duration: 60 },
  'partner.give-back': {
    points: 10,
    duration: 3600,
    message: "You've given back several orders. Call Foodz Kitchen if something's wrong.",
  },
  'partner.practice-offer': {
    points: 10,
    duration: 3600,
    message: "You've tried a lot of practice offers. Try again in {wait}.",
  },
  // Staff, per account.
  'delivery.read': { points: 120, duration: 60 },
  'delivery.staff-offer': {
    points: 60,
    duration: 3600,
    message: "You've sent a lot of offers in the last hour. Try again in {wait}.",
  },
  'delivery.take-off': {
    points: 30,
    duration: 3600,
    message: "You've taken orders off couriers many times this hour. Try again in {wait}.",
  },
  'delivery.restart': { points: 30, duration: 3600 },
  'delivery.courier-photo': { points: 60, duration: 60 },
  // Tracking (F8 B3, B4). The code's own fence stays `delivery.otp` (L6.3).
  'partner.delivery-step': { points: 30, duration: 60 },
  'partner.problem': {
    points: 10,
    duration: 3600,
    message: "You've reported a lot of problems. Call Foodz Kitchen if you need help.",
  },
  // F10 P67.2: the route admits every kind; after parsing, an accident or safety report counts
  // under its own generous policy, never F8's 10 an hour (the database already allows one per
  // delivery per kind).
  'partner.problem-route': { points: 120, duration: 3600 },
  'partner.problem-urgent': { points: 30, duration: 3600 },
  'tracking.map': { points: 120, duration: 60 },
  'tracking.confirm': { points: 60, duration: 3600 },
  'tracking.demo-run': {
    points: 6,
    duration: 3600,
    message: 'Demo deliveries are limited to 6 an hour. Try again in {wait}.',
  },
  // F9 (V10.1): ratings, the ledger's money actions, the report and the partner's earnings.
  'rating.submit': {
    points: 30,
    duration: 3600,
    message: "You've sent a lot of ratings. Try again in {wait}.",
  },
  'rating.moderate': {
    points: 120,
    duration: 3600,
    message: "You've changed a lot of ratings. Try again in {wait}.",
  },
  'earnings.cash-record': {
    points: 60,
    duration: 3600,
    message: "You've recorded a lot of cash hand-ins. Try again in {wait}.",
  },
  'earnings.adjust': {
    points: 30,
    duration: 3600,
    message: "You've made a lot of adjustments. Try again in {wait}.",
  },
  'earnings.payout': {
    points: 30,
    duration: 3600,
    message: "You've recorded a lot of payouts. Try again in {wait}.",
  },
  'report.export': {
    points: 20,
    duration: 3600,
    message: "You've exported a lot of reports. Try again in {wait}.",
  },
  'earnings.read': { points: 60, duration: 60 },
  'earnings.goal': {
    points: 20,
    duration: 600,
    message: "You've changed your goal a lot. Try again in {wait}.",
  },
  'earnings.staff-read': { points: 120, duration: 60 },
  // F10 (Q6.1): support. Customer filing limits are worded by the service with the store phone.
  'help.request': { points: 10, duration: 86_400 },
  'help.message': { points: 20, duration: 3600 },
  'help.read': { points: 120, duration: 60 },
  'report.courier': {
    points: 5,
    duration: 86_400,
    message: "You've sent a lot of reports today. Try again in {wait}.",
  },
  'partner.report': {
    points: 10,
    duration: 86_400,
    message: "You've sent a lot of reports today. Call Foodz Kitchen if you need help.",
  },
  // F10 P67.2: as above for the details step of an accident or safety report.
  'partner.report-route': { points: 120, duration: 86_400 },
  'partner.report-urgent': { points: 30, duration: 86_400 },
  'partner.report-read': { points: 60, duration: 60 },
  'upload.support-photo': {
    points: 30,
    duration: 3600,
    message: "You've added a lot of photos. Try again in {wait}.",
  },
  'support.decide': {
    points: 120,
    duration: 3600,
    message: "You've made a lot of changes. Try again in {wait}.",
  },
  'support.read': { points: 120, duration: 60 },
  'support.route': {
    points: 30,
    duration: 600,
    message: "You've opened a lot of routes. Try again in {wait}.",
  },
  'support.photo-link': { points: 120, duration: 600 },
  // F11 (Y3.2): channels are renewed every 30 s, so each one a tab listens to authorises twice a
  // minute; a few tabs with a handful of channels each stay well under this.
  'realtime.auth': { points: 240, duration: 60 },
  'upload.request': { points: 30, duration: 600 },
  // Polled every 1.5 s while an upload is checked, a few uploads at a time (F12.5 L4).
  'upload.status': { points: 240, duration: 60 },
  // Address suggestions while typing (debounced in the browser).
  'geo.search': { points: 30, duration: 60 },
  'geo.check': { points: 60, duration: 60 },
  // The same lookups for signed-out visitors (F3 U2), per network.
  'geo.guest-search': {
    points: 30,
    duration: 60,
    message: 'Too many address lookups from this network. Try again in {wait}.',
  },
  'geo.guest-check': {
    points: 30,
    duration: 60,
    message: 'Too many address checks from this network. Try again in {wait}.',
  },
  // Lookups the site sends to the public Photon server for signed-out visitors, all together:
  // its fair use is about one request a second, and going over could get the site blocked.
  'geo.photon': { points: 60, duration: 60 },
  'address.write': { points: 30, duration: 600 },
  'account.update': { points: 20, duration: 600 },
  'account.devices': { points: 30, duration: 600 },
  'account.export': {
    points: 5,
    duration: 3600,
    message: 'You can download your data again in {wait}.',
  },
  'account.delete': {
    points: 5,
    duration: 900,
    failClosed: true,
    message: 'Too many attempts. Try again in {wait}.',
  },
  // F12: campaigns and coupons (§16). `{at}` is the clock time in the store's zone.
  'campaign.read': { points: 120, duration: 60 },
  'campaign.notes': { points: 240, duration: 60 },
  'campaign.write': {
    points: 120,
    duration: 3600,
    message: "You've saved a lot of campaign changes this hour. Try again at {at}.",
  },
  'coupon.read': { points: 120, duration: 60 },
  'coupon.preview': { points: 240, duration: 60 },
  'coupon.uses': {
    points: 300,
    duration: 3600,
    message: "You've looked up a lot of uses this hour. Try again at {at}.",
  },
  'coupon.create': {
    points: 20,
    duration: 3600,
    message: "You've created 20 coupons this hour. Try again at {at}, or ask another admin.",
  },
  'coupon.update': {
    points: 60,
    duration: 3600,
    message: "You've changed a lot of coupons this hour. Try again at {at}.",
  },
  'coupon.switch': {
    points: 60,
    duration: 3600,
    message: "You've switched a lot of coupons on or off this hour. Try again at {at}.",
  },
  'coupon.suggest': { points: 30, duration: 600 },
  // F16: the overview's section reads; nine sections a page, each read again on every range.
  // F17 L4: each read can hold a connection for up to 25 s, and at most three run at once.
  'analytics.read': { points: 120, duration: 60 },
  // F17: the inbox, its read marks, its settings and the staff Needs attention card.
  'notifications.read': { points: 120, duration: 60 },
  'notifications.mark': { points: 120, duration: 60 },
  'notifications.settings': {
    points: 60,
    duration: 3600,
    failClosed: true,
    message: "You've changed a lot of settings this hour. Try again at {at}.",
  },
  'attention.read': { points: 120, duration: 60 },
  // F17 §7.2: only bad unsubscribe tokens spend this, so guessing can't lock out a real link.
  'unsubscribe.bad': {
    points: 20,
    duration: 600,
    failClosed: true,
    message: 'Too many tries. Try again at {at}.',
  },
  // Requests with a bad unsubscribe token, per network; open, so an outage never stops one.
  'unsubscribe.ceiling': { points: 300, duration: 60 },
  // F17 security review L2: a valid token's presses, per account. Open: a replay past it answers
  // done and changes nothing, and an outage never stops an unsubscribe.
  'unsubscribe.user': { points: 10, duration: 60 },
  // F18 security review L3: a valid token's page loads, per account, apart from the presses, so
  // mail scanners opening the link can't spend the limit a real one-click POST needs.
  'unsubscribe.page': { points: 30, duration: 60 },
  // F18 §16: the audit log viewer and the store settings, per staff account.
  'audit.read': {
    points: 120,
    duration: 60,
    message: "You're moving through the log quickly. Try again at {at}.",
  },
  'audit.search': {
    points: 60,
    duration: 60,
    message: 'Too many searches in a minute. Try again at {at}.',
  },
  'audit.export': {
    points: 5,
    duration: 3600,
    failClosed: true,
    message: 'You can export again at {at}.',
    unavailableMessage: 'Exports are paused for a moment. Try again in a minute.',
  },
  'settings.read': {
    points: 120,
    duration: 60,
    message: 'Too many reads in a minute. Try again at {at}.',
  },
  'settings.preview': {
    points: 60,
    duration: 60,
    message: 'Too many reviews in a minute. Try again at {at}.',
  },
  'settings.write': {
    points: 30,
    duration: 3600,
    failClosed: true,
    message: "You've saved a lot of changes this hour. You can save again at {at}.",
    unavailableMessage: 'Saving store settings is paused for a moment. Try again in a minute.',
  },
  // Open on purpose (Lead decision 5): the kitchen's emergency control must work in an outage.
  'orders.pause': {
    points: 20,
    duration: 3600,
    message: "You've changed the pause a lot this hour. Try again at {at}.",
  },
  // F12.5: the menu admin (§12). A "Save and put on the menu" counts once, under `menu.save`.
  'menu.read': { points: 120, duration: 60 },
  'menu.field-check': { points: 240, duration: 60 },
  'menu.impact': { points: 120, duration: 60 },
  'menu.save': {
    points: 120,
    duration: 3600,
    message: "You've saved a lot of dish changes this hour. Try again at {at}.",
  },
  'menu.price': {
    points: 60,
    duration: 3600,
    message: "You've changed 60 prices this hour. Try again at {at}, or ask another admin.",
  },
  'menu.state': {
    points: 60,
    duration: 3600,
    message: "You've hidden or put back a lot of dishes this hour. Try again at {at}.",
  },
  'menu.delete': {
    points: 20,
    duration: 3600,
    message: "You've deleted 20 dishes this hour. Try again at {at}, or ask another admin.",
  },
  'menu.order': {
    points: 60,
    duration: 3600,
    message: "You've saved the menu order a lot this hour. Try again at {at}.",
  },
  'menu.undo': {
    points: 120,
    duration: 3600,
    message: "You've undone a lot of changes this hour. Try again at {at}.",
  },
  // F13: the blog (contract §10). The per-post save key is `user:<id>:post:<id>`.
  'blog.read': { points: 120, duration: 60 },
  'blog.autosave': {
    points: 1800,
    duration: 3600,
    message: "You've saved a lot this hour. Your changes are kept here; try again at {at}.",
  },
  'blog.autosave-post': {
    points: 3,
    duration: 6,
    message: 'Saving too fast. Try again in {wait}.',
  },
  // F19 (F13 F7): new posts per account, whatever new id each first save sends.
  'blog.create': {
    points: 30,
    duration: 3600,
    message: "You've started a lot of posts this hour. Try again at {at}.",
  },
  'blog.publish': {
    points: 60,
    duration: 3600,
    message: "You've published a lot of posts this hour. Try again at {at}.",
  },
  'blog.write': {
    points: 120,
    duration: 3600,
    message: "You've changed a lot of posts this hour. Try again at {at}.",
  },
  // An alert goes at the 5th unpublish in an hour.
  'blog.unpublish': {
    points: 30,
    duration: 3600,
    message: "You've unpublished 30 posts this hour. Try again at {at}, or ask another admin.",
  },
  'blog.delete': {
    points: 30,
    duration: 3600,
    message: "You've deleted 30 drafts this hour. Try again at {at}.",
  },
  'blog.tag': {
    points: 60,
    duration: 3600,
    message: "You've changed a lot of tags this hour. Try again at {at}.",
  },
  // F15: site content (C §11). The per-item save key is `user:<id>:<slug>`.
  'content.read': { points: 240, duration: 60 },
  'content.autosave': {
    points: 1800,
    duration: 3600,
    message: "You've saved many times this hour. Try again at {at}.",
  },
  'content.autosave-item': {
    points: 1,
    duration: 2,
    message: 'Saving too fast. Try again in {wait}.',
  },
  'content.publish': {
    points: 60,
    duration: 3600,
    message: "You've published 60 times this hour. Try again at {at}.",
  },
  // A legal publish never runs unlimited.
  'content.publish-legal': {
    points: 10,
    duration: 3600,
    failClosed: true,
    message:
      "You've published 10 legal versions this hour. Try again at {at}, or ask another admin.",
  },
  'content.write': {
    points: 120,
    duration: 3600,
    message: "You've made many changes this hour. Try again at {at}.",
  },
  search: { points: 60, duration: 60, message: "You're searching very fast. Try again in {wait}." },
  // F19 2.4: what the content security policy blocked, as browsers report it; one page can
  // send a few at once.
  'csp.report': { points: 30, duration: 60 },
  'action.default': { points: 60, duration: 60 },
} as const satisfies Record<string, Policy>;

export type RateLimitPolicy = keyof typeof POLICIES;

const policyOf = (policy: RateLimitPolicy): Policy => POLICIES[policy];

const limiters = new Map<RateLimitPolicy, RateLimiterRedis>();

function limiterFor(policy: RateLimitPolicy) {
  let limiter = limiters.get(policy);
  if (!limiter) {
    const { points, duration, blockDuration } = policyOf(policy);
    limiter = new RateLimiterRedis({
      storeClient: redis,
      keyPrefix: `rl:${policy}`,
      useRedisPackage: false,
      points,
      duration,
      blockDuration,
    });
    limiters.set(policy, limiter);
  }
  return limiter;
}

/** "45 seconds", "1 minute", "10 minutes", "1 hour". */
export function formatWait(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return `${s} ${s === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.ceil(s / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  if (minutes === 60) return '1 hour';
  // Under two hours minutes say it exactly: an hour-long limit read a second late is "61 minutes",
  // not "2 hours".
  if (minutes < 120) return `${minutes} minutes`;
  return `${Math.ceil(minutes / 60)} hours`;
}

/** "6:31 pm" in the store's zone (F12 §16's `{at}`). */
export function clockAt(at: Date, timeZone: string): string {
  return at
    .toLocaleString('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
}

/**
 * The 429 for a policy, with the real wait in the message and in `retryAfterSeconds`. A message
 * with `{at}` names the clock time in `timeZone` and adds `details.retryAt`.
 */
export function limitError(
  policy: RateLimitPolicy,
  msBeforeNext: number,
  options: { now?: Date; timeZone?: string } = {},
): AppError {
  const { duration, blockDuration, message: template } = policyOf(policy);
  // A wait is never longer than the policy's own window (or block): Redis's clock running a
  // moment ahead of ours would otherwise read a 15-minute limit as 901 s, "16 minutes".
  const longest = Math.max(duration, blockDuration ?? 0);
  const retryAfterSeconds = Math.min(longest, Math.max(1, Math.ceil(msBeforeNext / 1000)));
  if (template?.includes('{at}')) {
    const retryAt = new Date((options.now ?? new Date()).getTime() + retryAfterSeconds * 1000);
    const words = template.replace(
      '{at}',
      clockAt(retryAt, options.timeZone ?? 'America/New_York'),
    );
    return new AppError('RATE_LIMITED', words, 429, {
      retryAfterSeconds,
      details: { retryAt: retryAt.toISOString() },
    });
  }
  return template
    ? rateLimited(template.replace('{wait}', formatWait(retryAfterSeconds)), retryAfterSeconds)
    : rateLimited(
        `Too many requests. Try again in ${formatWait(retryAfterSeconds)}.`,
        retryAfterSeconds,
      );
}

/** The store's zone, read only when a refusal names a clock time. */
async function storeZone(): Promise<string | undefined> {
  try {
    const { getStoreStatus } = await import('@/server/modules/menu/service');
    return (await getStoreStatus()).timeZone;
  } catch (error) {
    logger.warn({ err: error }, 'store zone unavailable for a limit message');
    return undefined;
  }
}

function outage(policy: RateLimitPolicy, error: unknown): AppError | undefined {
  logger.warn({ err: error, policy }, 'rate limiter unavailable');
  const { failClosed, unavailableMessage } = policyOf(policy);
  return failClosed ? unavailable(unavailableMessage) : undefined;
}

/** A consumed point that can be given back when the request turns out not to count. */
export interface Attempt {
  /** Points used in the window, this one included. 0 when the limiter was unavailable. */
  consumed: number;
  refund(): Promise<void>;
}

const noAttempt: Attempt = { consumed: 0, refund: async () => {} };

/**
 * Consumes one point and returns a handle to give it back. Throws a 429 AppError when the caller
 * is over the limit, or a 503 when a fail-closed limiter is down.
 */
export async function takeAttempt(policy: RateLimitPolicy, callerKey: string): Promise<Attempt> {
  const key = storedKey(callerKey);
  let result: RateLimiterRes;
  try {
    await waitUntilReady();
    result = await limiterFor(policy).consume(key);
  } catch (error) {
    if (error instanceof RateLimiterRes) {
      const zone = policyOf(policy).message?.includes('{at}') ? await storeZone() : undefined;
      throw limitError(policy, error.msBeforeNext, { timeZone: zone });
    }
    const refusal = outage(policy, error);
    if (refusal) throw refusal;
    return noAttempt;
  }
  let refunded = false;
  return {
    consumed: result.consumedPoints,
    async refund() {
      if (refunded) return;
      refunded = true;
      try {
        await limiterFor(policy).reward(key, 1);
      } catch (error) {
        logger.warn({ err: error, policy }, 'could not refund a rate-limit point');
      }
    },
  };
}

/**
 * The key a counter is kept under. A per-network key (`ip:<address>`) counts the client's
 * network, so an IPv6 client can't reset its limits by moving within its /64 (F3 security S4).
 */
function storedKey(key: string): string {
  return key.startsWith('ip:') ? `ip:${networkOf(key.slice(3))}` : key;
}

/** Consumes one point; throws a 429 AppError when the caller is over the limit. */
export async function enforceRateLimit(policy: RateLimitPolicy, key: string) {
  await takeAttempt(policy, key);
}

/** One limit to count against: a policy and the caller's key under it. */
export interface LimitCheck {
  policy: RateLimitPolicy;
  key: string;
}

/**
 * Consumes one point under each check, all or nothing: if any is over its limit (429) or down
 * and fail-closed (503), the points already taken are given back and that error is thrown. A
 * 429 wins over a 503, and the longest wait wins among 429s. The returned attempt refunds every
 * point at once.
 */
export async function takeAttempts(checks: readonly LimitCheck[]): Promise<Attempt> {
  const results = await Promise.allSettled(
    checks.map(({ policy, key }) => takeAttempt(policy, key)),
  );
  const taken = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
  if (errors.length > 0) {
    await Promise.all(taken.map((attempt) => attempt.refund()));
    const refusals = errors.filter((error) => error instanceof AppError);
    const limited = refusals
      .filter((error) => error.code === 'RATE_LIMITED')
      .toSorted((a, b) => (b.retryAfterSeconds ?? 0) - (a.retryAfterSeconds ?? 0));
    throw limited[0] ?? refusals[0] ?? errors[0];
  }
  return {
    consumed: Math.max(0, ...taken.map((attempt) => attempt.consumed)),
    async refund() {
      await Promise.all(taken.map((attempt) => attempt.refund()));
    },
  };
}

/**
 * Whether any check is blocked right now, without using a point: the 429 to answer with, or
 * null. Lets a caller refuse everything while a block lasts (so the refusal can't tell anything
 * apart) and otherwise count only what it means to count. Throws a 503 when a fail-closed
 * limiter is down.
 */
export async function blockedFor(checks: readonly LimitCheck[]): Promise<AppError | null> {
  const states = await Promise.all(
    checks.map(async ({ policy, key }) => {
      try {
        await waitUntilReady();
        return { policy, state: await limiterFor(policy).get(storedKey(key)) };
      } catch (error) {
        const refusal = outage(policy, error);
        if (refusal) throw refusal;
        return { policy, state: null };
      }
    }),
  );
  const blocked = states
    .filter(({ policy, state }) => state !== null && state.consumedPoints > policyOf(policy).points)
    .toSorted((a, b) => (b.state?.msBeforeNext ?? 0) - (a.state?.msBeforeNext ?? 0));
  const [longest] = blocked;
  return longest ? limitError(longest.policy, longest.state?.msBeforeNext ?? 0) : null;
}

/** Clears a caller's counter, e.g. the sign-in lockout once the password has been reset. */
export async function resetRateLimit(policy: RateLimitPolicy, key: string) {
  try {
    await waitUntilReady();
    await limiterFor(policy).delete(storedKey(key));
  } catch (error) {
    logger.warn({ err: error, policy }, 'could not reset a rate limit');
  }
}

/** Limiter keys never hold an email address in clear. */
export function emailKey(email: string) {
  return `email:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex')}`;
}
