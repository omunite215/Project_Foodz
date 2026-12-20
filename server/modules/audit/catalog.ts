/*
 * F18 §1.1: every audit action the app writes, its category and how its sentence reads. No
 * server imports, so the list and the literal-scan test read it alone. An action the catalog
 * doesn't hold (an old row) reads "An entry of a kind this page doesn't describe [code]" and
 * matches no category.
 */

export const CATEGORIES = {
  'sign-in': 'Sign-in and security',
  accounts: 'Accounts and data',
  'bans-and-roles': 'Bans and roles',
  refunds: 'Refunds and credit',
  'support-cases': 'Support cases',
  orders: 'Orders',
  deliveries: 'Deliveries',
  partners: 'Partners',
  'courier-money': 'Courier money',
  'menu-and-reviews': 'Menu and reviews',
  exports: 'Exports and figures',
  'store-settings': 'Store settings',
  'audit-log': 'Audit log',
  promotions: 'Promotions',
  notifications: 'Notifications and email',
  content: 'Blog and site content',
  messages: 'Messages',
} as const;
export type CategorySlug = keyof typeof CATEGORIES;
export const isCategorySlug = (value: string): value is CategorySlug =>
  Object.hasOwn(CATEGORIES, value);
export const CATEGORY_SLUGS: CategorySlug[] = Object.keys(CATEGORIES).filter(isCategorySlug);

/** One action: its category, the verb phrase after the person, and the facts it may show. */
export interface CatalogEntry {
  category: CategorySlug;
  /** "signed in", "changed the store settings". */
  did: string;
  /** Data keys shown on the entry's page and in the export, with their labels. */
  facts?: Readonly<Record<string, string>>;
}

const e = (
  category: CategorySlug,
  did: string,
  facts?: Readonly<Record<string, string>>,
): CatalogEntry => ({ category, did, ...(facts && { facts }) });

const REASON = { reason: 'Reason' } as const;

export const AUDIT_CATALOG = {
  // Sign-in and security
  'auth.sign-in': e('sign-in', 'signed in', { method: 'Method' }),
  'auth.sign-in-failed': e('sign-in', 'failed to sign in', REASON),
  'auth.two-factor-failed': e('sign-in', 'entered a wrong two-factor code'),
  'auth.password-changed': e('sign-in', 'changed their password'),
  'auth.password-reset': e('sign-in', 'reset their password'),
  'auth.breach-check-skipped': e(
    'sign-in',
    'set a password without the breach check (it was down)',
  ),
  'account.two-factor-enabled': e('sign-in', 'turned on two-factor'),
  'account.two-factor-disabled': e('sign-in', 'turned off two-factor'),
  'account.backup-codes-renewed': e('sign-in', 'renewed their backup codes'),
  'account.device-signed-out': e('sign-in', 'signed out a device'),
  'account.other-devices-signed-out': e('sign-in', 'signed out their other devices'),
  'user.signed-out-everywhere': e('sign-in', 'signed an account out everywhere'),
  'staff.step-up': e('sign-in', 'entered a code to continue', {
    outcome: 'Outcome',
    method: 'Method',
    for: 'For',
  }),
  'account.email-changed': e('sign-in', 'confirmed a new email address'),
  // Accounts and data
  'account.data-exported': e('accounts', 'downloaded their data'),
  'account.deleted': e('accounts', 'deleted their account'),
  // Bans and roles
  'user.banned': e('bans-and-roles', 'suspended an account', REASON),
  'user.ban-pending': e('bans-and-roles', 'planned a suspension', REASON),
  'user.ban-started': e('bans-and-roles', 'started a planned suspension'),
  'user.ban-undone': e('bans-and-roles', 'undid a suspension'),
  'user.ban-cancelled': e('bans-and-roles', 'cancelled a planned suspension'),
  'user.ban-changed': e('bans-and-roles', 'changed a suspension'),
  'user.unbanned': e('bans-and-roles', 'lifted a suspension'),
  'user.ban-expired': e('bans-and-roles', 'ended a suspension on time'),
  'user.role-changed': e('bans-and-roles', 'changed an account’s role', { from: 'From', to: 'To' }),
  // Refunds and credit
  'support.refund-approved': e('refunds', 'approved a refund', { amountCents: 'Amount' }),
  'support.refund-rejected': e('refunds', 'turned down a refund'),
  'support.refund-retried': e('refunds', 'retried a refund'),
  'support.refund-switched-to-credit': e('refunds', 'gave store credit instead of a refund'),
  'support.credit-issued': e('refunds', 'issued store credit', { amountCents: 'Amount' }),
  'support.credit-removed': e('refunds', 'removed store credit'),
  'order.refund-issued': e('refunds', 'refunded an order', { amountCents: 'Amount' }),
  // Support cases
  'support.case-taken': e('support-cases', 'took a case'),
  'support.case-assigned': e('support-cases', 'assigned a case'),
  'support.needs-admin': e('support-cases', 'sent a case to an admin'),
  'support.info-requested': e('support-cases', 'asked a customer for details'),
  'support.order-help-answered': e('support-cases', 'answered an order help request'),
  'support.report-upheld': e('support-cases', 'upheld a courier report'),
  'support.report-dismissed': e('support-cases', 'dismissed a courier report'),
  'support.partner-warned': e('support-cases', 'warned a courier'),
  'support.incident-closed': e('support-cases', 'closed an incident'),
  // Orders
  'order.refused': e('orders', 'refused an order'),
  'order.cancelled-by-staff': e('orders', 'cancelled an order', REASON),
  'order.cancelled': e('orders', 'cancelled an order', REASON),
  'order.moved-back': e('orders', 'moved an order back a step'),
  'order.marked-picked-up': e('orders', 'marked an order picked up'),
  'order.marked-delivered': e('orders', 'marked an order delivered'),
  // Deliveries
  'delivery.offer-sent': e('deliveries', 'sent a delivery offer'),
  'delivery.unassigned': e('deliveries', 'took an order off a courier'),
  'delivery.search-restarted': e('deliveries', 'restarted a courier search'),
  'tracking.handover-confirmed': e('deliveries', 'confirmed a handover'),
  'tracking.asked-to-wait': e('deliveries', 'asked a courier to wait'),
  'tracking.demo-run-started': e('deliveries', 'started a demo delivery'),
  // Partners
  'partner.applied': e('partners', 'applied to deliver'),
  'partner.withdrawn': e('partners', 'withdrew an application'),
  'partner.document-viewed': e('partners', 'viewed a partner document'),
  'partner.approved': e('partners', 'approved a partner'),
  'partner.sent-back': e('partners', 'sent an application back'),
  'partner.rejected': e('partners', 'rejected an application'),
  'partner.suspended': e('partners', 'suspended a partner'),
  'partner.reinstated': e('partners', 'reinstated a partner'),
  'partner.reopened': e('partners', 'reopened an application'),
  // Courier money
  'earnings.cash-recorded': e('courier-money', 'recorded cash from a courier', {
    amountCents: 'Amount',
  }),
  'earnings.adjusted': e('courier-money', 'adjusted a courier’s earnings', {
    amountCents: 'Amount',
  }),
  'earnings.payout-recorded': e('courier-money', 'recorded a payout', { amountCents: 'Amount' }),
  // Menu and reviews
  'menu.dish-sold-out': e('menu-and-reviews', 'marked a dish sold out'),
  'menu.dish-back-on': e('menu-and-reviews', 'put a dish back on'),
  'rating.excluded': e('menu-and-reviews', 'left a rating out of the average'),
  'rating.included': e('menu-and-reviews', 'counted a rating again'),
  'menu.dish-duplicated': e('menu-and-reviews', 'copied a dish'),
  'menu.dish-price-changed': e('menu-and-reviews', 'changed a dish’s price'),
  'menu.dish-deleted': e('menu-and-reviews', 'deleted a dish'),
  'menu.order-changed': e('menu-and-reviews', 'changed the menu order'),
  'menu.undone': e('menu-and-reviews', 'undid a menu change'),
  'review.hidden': e('menu-and-reviews', 'hid a shared review'),
  // Exports and figures
  'report.exported': e('exports', 'exported a report', { report: 'Report', rows: 'Rows' }),
  'analytics.update-requested': e('exports', 'asked for fresh figures'),
  'analytics.rebuilt': e('exports', 'rebuilt the figures'),
  // Store settings
  'settings.changed': e('store-settings', 'changed the store settings', {
    version: 'Version',
    fields: 'Changed',
    codeChecked: 'Code checked',
  }),
  'orders.paused': e('store-settings', 'paused new orders', {
    until: 'Until',
    untilClosing: 'Until closing',
  }),
  'orders.resumed': e('store-settings', 'resumed new orders', { minutesEarly: 'Minutes early' }),
  // Audit log
  'audit.exported': e('audit-log', 'exported the audit log', {
    rows: 'Rows',
    from: 'From',
    to: 'To',
  }),
  'audit.retention-run': e('audit-log', 'cleaned up old entries', {
    removed: 'Removed',
    cleared: 'Network details cleared',
  }),
  // Promotions
  'campaign.created': e('promotions', 'created a campaign'),
  'campaign.updated': e('promotions', 'updated a campaign'),
  'campaign.scheduled': e('promotions', 'scheduled a campaign'),
  'campaign.rescheduled': e('promotions', 'rescheduled a campaign'),
  'campaign.order-changed': e('promotions', 'reordered campaigns'),
  'campaign.paused': e('promotions', 'paused a campaign'),
  'campaign.resumed': e('promotions', 'resumed a campaign'),
  'campaign.ended': e('promotions', 'ended a campaign'),
  'campaign.undone': e('promotions', 'undid a campaign change'),
  'campaign.restored': e('promotions', 'restored a campaign version'),
  'campaign.duplicated': e('promotions', 'duplicated a campaign'),
  'campaign.deleted': e('promotions', 'deleted a campaign draft'),
  'campaign.started': e('promotions', 'started a campaign'),
  'campaign.old-price-left': e('promotions', 'left an old price on a campaign'),
  'coupon.created': e('promotions', 'created a coupon'),
  'coupon.updated': e('promotions', 'updated a coupon'),
  'coupon.switched-off': e('promotions', 'switched a coupon off'),
  'coupon.switched-on': e('promotions', 'switched a coupon on'),
  'coupon.deleted': e('promotions', 'deleted a coupon'),
  'coupon.used-up': e('promotions', 'saw a coupon used up'),
  // Notifications and email
  'offers-email.saved': e('notifications', 'saved an offers email'),
  'offers-email.test-sent': e('notifications', 'sent a test offers email'),
  'offers-email.scheduled': e('notifications', 'scheduled an offers email'),
  'offers-email.undone': e('notifications', 'undid an offers email change'),
  'offers-email.cancelled': e('notifications', 'cancelled an offers email'),
  'offers-email.stopped': e('notifications', 'stopped an offers email'),
  'offers-email.sent': e('notifications', 'sent an offers email'),
  'policy-email.sent': e('notifications', 'sent a policy email'),
  'staff-notifications.changed': e('notifications', 'changed staff notifications'),
  // Blog and site content
  'blog.post-created': e('content', 'created a blog post'),
  'blog.post-edited': e('content', 'edited a blog post'),
  'blog.post-published': e('content', 'published a blog post'),
  'blog.post-republished': e('content', 'published a blog post again'),
  'blog.post-scheduled': e('content', 'scheduled a blog post'),
  'blog.post-schedule-cancelled': e('content', 'cancelled a scheduled blog post'),
  'blog.post-unpublished': e('content', 'unpublished a blog post'),
  'blog.post-featured': e('content', 'featured a blog post'),
  'blog.post-unfeatured': e('content', 'stopped featuring a blog post'),
  'blog.post-deleted': e('content', 'deleted a blog post'),
  'blog.post-undeleted': e('content', 'brought back a deleted blog post'),
  'blog.tag-created': e('content', 'created a blog tag'),
  'blog.tag-deleted': e('content', 'deleted a blog tag'),
  'content.item-published': e('content', 'published a site page or text'),
  'content.changes-discarded': e('content', 'discarded changes to a site page or text'),
  'content.item-restored': e('content', 'restored an earlier version of a site page or text'),
  'content.picture-attached': e('content', 'attached a picture to the site'),
  // Messages
  'contact.taken': e('messages', 'took a message'),
  'contact.taken-over': e('messages', 'took over a message'),
  'contact.released': e('messages', 'released a message'),
  'contact.assigned': e('messages', 'assigned a message'),
  'contact.reply-queued': e('messages', 'queued a reply to a message'),
  'contact.reply-undone': e('messages', 'undid a reply before it was sent'),
  'contact.closed': e('messages', 'closed a message'),
  'contact.reopened': e('messages', 'reopened a message'),
  'contact.spam': e('messages', 'marked a message as spam'),
  'contact.not-spam': e('messages', 'marked a message as not spam'),
} as const satisfies Record<string, CatalogEntry>;

export type AuditAction = keyof typeof AUDIT_CATALOG;

export const isAuditAction = (action: string): action is AuditAction =>
  Object.hasOwn(AUDIT_CATALOG, action);

export const catalogEntry = (action: string): CatalogEntry | null =>
  isAuditAction(action) ? AUDIT_CATALOG[action] : null;

/** The actions of the categories, for the filter's SQL. */
export const actionsIn = (categories: readonly CategorySlug[]): string[] =>
  Object.entries(AUDIT_CATALOG)
    .filter(([, entry]) => categories.includes(entry.category))
    .map(([action]) => action);

export const UNKNOWN_SENTENCE = "An entry of a kind this page doesn't describe";
