import type { RateLimitPolicy } from './rate-limit';

/*
 * F19 2.1 (S H8): what each rate limit counts per. The README's rate-limit table is made from
 * this and the limits themselves (tests/unit/rate-limit-inventory.test.ts); a policy missing
 * here fails the type check, and a table out of step with the code fails that test.
 */

export const LIMIT_KEYS = {
  caller:
    "The signed-in account. A shared demo account counts per visitor network (IPv4 address or IPv6 /64), so one visitor can't use up the others, and signing in again brings no fresh count.",
  account: 'The account itself, demo or not: guards against guessing and per-account caps.',
  network: "The client's IPv4 address, or its IPv6 /64.",
  email: 'A hash of the email address.',
  session: 'The browser session.',
  site: 'One counter for the whole site.',
  'caller or network': 'The caller when signed in, otherwise the network.',
  'account and item': 'The account, counted apart for each post or page it edits.',
  reserved: 'Kept for a page that is not in this build yet.',
} as const;

export type LimitKey = keyof typeof LIMIT_KEYS;

export const POLICY_KEYS = {
  'auth.sign-in.email': 'email',
  'auth.sign-in.ip': 'network',
  'auth.sign-up': 'network',
  'auth.sign-up.any': 'network',
  'auth.password-reset.email': 'email',
  'auth.password-reset.ip': 'network',
  'auth.reset-password': 'network',
  'auth.verify-email.cooldown': 'account',
  'auth.verify-email': 'account',
  'auth.change-email': 'account',
  'auth.change-password': 'account',
  'auth.two-factor': 'network',
  'auth.default': 'caller or network',
  'auth.demo-sign-in': 'network',
  'email.account-exists': 'email',
  'coupon.miss.user': 'account',
  'coupon.miss.ip': 'network',
  'cart.quote': 'network',
  'favorites.write': 'caller',
  'favorites.read': 'caller',
  'order.place.user': 'caller',
  'order.place.ip': 'network',
  'payment.decline.user': 'account',
  'payment.decline.ip': 'network',
  'order.status': 'caller',
  'order.read': 'caller',
  'order.cancel': 'caller',
  'order.pay': 'caller',
  'cards.read': 'caller',
  'cards.write': 'caller',
  'webhook.stripe': 'network',
  'menu.check': 'network',
  'board.read': 'caller',
  'order.find': 'caller',
  'order.move': 'caller',
  'order.undo': 'caller',
  'order.move-back': 'caller',
  'order.refuse': 'caller',
  'order.staff-cancel': 'caller',
  'order.handover': 'caller',
  'order.reorder': 'caller',
  'menu.availability': 'caller',
  'staff.step-up': 'account',
  'contact.page': 'network',
  'contact.submit': 'network',
  'contact.submit-day': 'network',
  'contact.submit-address': 'email',
  'contact.submit-site': 'site',
  'contact.read': 'caller',
  'contact.write': 'caller',
  'contact.reply': 'caller',
  'review.read': 'caller',
  'review.moderate': 'caller',
  'review.report': 'reserved',
  'support.create': 'reserved',
  'delivery.otp': 'account',
  'partner.location': 'caller',
  'partner.apply': 'caller',
  'partner.application-edit': 'caller',
  'partner.withdraw': 'caller',
  'partner.availability': 'caller',
  'partner.me': 'caller',
  'partner.review-read': 'caller',
  'partner.document-link': 'caller',
  'partner.decide': 'caller',
  'partner.suspend': 'caller',
  'partner.reinstate': 'caller',
  'user.read': 'caller',
  'user.search': 'caller',
  'user.ban': 'caller',
  'user.undo': 'caller',
  'user.unban': 'caller',
  'user.ban-change': 'caller',
  'user.sign-out-all': 'caller',
  'user.role-change': 'caller',
  'auth.ban-screen': 'network',
  'account.two-factor-password': 'account',
  'account.two-factor-code': 'account',
  'partner.offer-answer': 'caller',
  'partner.offer-current': 'caller',
  'partner.give-back': 'caller',
  'partner.practice-offer': 'session',
  'delivery.read': 'caller',
  'delivery.staff-offer': 'caller',
  'delivery.take-off': 'caller',
  'delivery.restart': 'caller',
  'delivery.courier-photo': 'caller',
  'partner.delivery-step': 'caller',
  'partner.problem': 'account',
  'partner.problem-route': 'caller',
  'partner.problem-urgent': 'account',
  'tracking.map': 'caller',
  'tracking.confirm': 'caller',
  'tracking.demo-run': 'caller',
  'rating.submit': 'caller',
  'rating.moderate': 'caller',
  'earnings.cash-record': 'caller',
  'earnings.adjust': 'caller',
  'earnings.payout': 'caller',
  'report.export': 'caller',
  'earnings.read': 'caller',
  'earnings.goal': 'caller',
  'earnings.staff-read': 'caller',
  'help.request': 'account',
  'help.message': 'account',
  'help.read': 'caller',
  'report.courier': 'caller',
  'partner.report': 'account',
  'partner.report-route': 'caller',
  'partner.report-urgent': 'account',
  'partner.report-read': 'caller',
  'upload.support-photo': 'account',
  'support.decide': 'caller',
  'support.read': 'caller',
  'support.route': 'reserved',
  'support.photo-link': 'caller',
  'realtime.auth': 'caller',
  'upload.request': 'caller',
  'upload.status': 'caller',
  'geo.search': 'caller',
  'geo.check': 'caller',
  'geo.guest-search': 'network',
  'geo.guest-check': 'network',
  'geo.photon': 'site',
  'address.write': 'caller',
  'account.update': 'caller',
  'account.devices': 'caller',
  'account.export': 'caller',
  'account.delete': 'caller',
  'campaign.read': 'caller',
  'campaign.notes': 'caller',
  'campaign.write': 'caller',
  'coupon.read': 'caller',
  'coupon.preview': 'caller',
  'coupon.uses': 'caller',
  'coupon.create': 'caller',
  'coupon.update': 'caller',
  'coupon.switch': 'caller',
  'coupon.suggest': 'caller',
  'analytics.read': 'caller',
  'notifications.read': 'caller',
  'notifications.mark': 'caller',
  'notifications.settings': 'caller',
  'attention.read': 'caller',
  'unsubscribe.bad': 'network',
  'unsubscribe.ceiling': 'network',
  'unsubscribe.user': 'account',
  'unsubscribe.page': 'account',
  'audit.read': 'caller',
  'audit.search': 'caller',
  'audit.export': 'reserved',
  'settings.read': 'caller',
  'settings.preview': 'caller',
  'settings.write': 'caller',
  'orders.pause': 'caller',
  'menu.read': 'caller',
  'menu.field-check': 'caller',
  'menu.impact': 'caller',
  'menu.save': 'caller',
  'menu.price': 'caller',
  'menu.state': 'caller',
  'menu.delete': 'caller',
  'menu.order': 'caller',
  'menu.undo': 'caller',
  'blog.read': 'caller',
  'blog.autosave': 'caller',
  'blog.autosave-post': 'account and item',
  'blog.create': 'account',
  'blog.publish': 'caller',
  'blog.write': 'caller',
  'blog.unpublish': 'account',
  'blog.delete': 'caller',
  'blog.tag': 'caller',
  'content.read': 'caller',
  'content.autosave': 'caller',
  'content.autosave-item': 'account and item',
  'content.publish': 'caller',
  'content.publish-legal': 'account',
  'content.write': 'caller',
  search: 'network',
  'csp.report': 'network',
  'action.default': 'caller or network',
} as const satisfies Record<RateLimitPolicy, LimitKey>;

interface PolicyFacts {
  points: number;
  duration: number;
  blockDuration?: number;
  failClosed?: boolean;
}

/** "2 s", "1 min", "15 min", "1 h", "24 h". */
export function windowText(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${seconds / 60} min`;
  return `${seconds / 3600} h`;
}

const isPolicy = (name: string): name is RateLimitPolicy => Object.hasOwn(POLICY_KEYS, name);

/** The README's table, one row per limit in the order they are declared, then the keys. */
export function rateLimitTable(policies: Readonly<Record<RateLimitPolicy, PolicyFacts>>): string {
  const rows = Object.keys(policies)
    .filter(isPolicy)
    .map((name) => {
      const { points, duration, blockDuration, failClosed } = policies[name];
      const allowed = blockDuration
        ? `${points}, then blocked ${windowText(blockDuration)}`
        : `${points}`;
      const outage = failClosed ? 'refuses' : 'allows';
      return `| \`${name}\` | ${allowed} | ${windowText(duration)} | ${outage} | ${POLICY_KEYS[name]} |`;
    });
  const keys = Object.entries(LIMIT_KEYS).map(([key, text]) => `- **${key}**: ${text}`);
  return [
    '| Limit | Allowed | Window | Redis down | Counted per |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
    ...keys,
  ].join('\n');
}
