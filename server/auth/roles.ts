import { createAccessControl } from 'better-auth/plugins/access';
import { defaultStatements } from 'better-auth/plugins/admin/access';

export const ROLES = [
  'customer',
  'partner',
  'kitchen',
  'support',
  'content_editor',
  'admin',
] as const;
export type Role = (typeof ROLES)[number];

export const STAFF_ROLES: readonly Role[] = ['kitchen', 'support', 'content_editor', 'admin'];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function isStaff(role: Role) {
  return STAFF_ROLES.includes(role);
}

/**
 * Where a role's sign-in lands when no address was asked for: staff on their tools (F5 A1.1),
 * partners on the partner app (F6 P7.3). Customers and applicants: null, so they go back.
 */
export function roleHome(role: Role): '/admin' | '/partner' | null {
  if (isStaff(role)) return '/admin';
  return role === 'partner' ? '/partner' : null;
}

/** Everything a signed-in actor can be allowed to do. Deny unless listed. */
export const statements = {
  ...defaultStatements,
  // F11: the library's own user verbs stay for its plugin (its HTTP endpoints are closed, Y1.4);
  // the rest are the user list, bans, lifting, changing a ban and staff's sign-out everywhere.
  user: [
    ...defaultStatements.user,
    'read-member',
    'read-staff',
    'ban-staff',
    'lift-ban',
    'change-ban',
    'sign-out',
  ],
  // F5: `refuse` turns down a New order (the kitchen has no `cancel`, U2); `move-back` and
  // `hand-over` are ADMIN's overrides (A8.3, A9).
  order: [
    'create',
    'read-own',
    'read-any',
    'update-status',
    'refuse',
    'move-back',
    'hand-over',
    'cancel',
    'refund',
  ],
  // `update-availability` is "86 it" from the board: sold out or back on, nothing else. F12.5:
  // `read` is the menu admin; `update-price` changes the price of a dish that has been on the menu.
  menu: ['read', 'create', 'update', 'update-price', 'delete', 'update-availability'],
  // F12: `read-uses` is the uses list and figures; `pick` is the campaign builder's code picker.
  coupon: ['read', 'read-uses', 'pick', 'create', 'update', 'delete'],
  campaign: ['read', 'create', 'update', 'delete'],
  // F13: `read` opens the blog's staff screens.
  blog: ['read', 'create', 'update', 'publish', 'delete'],
  // F15: `read` opens Site content; `publish-legal` publishes the Terms, the Privacy Policy and
  // the Partner Terms (ADMIN only, with a code).
  content: ['read', 'update', 'publish', 'publish-legal'],
  // F18: the store settings page (`read`), saving a section (`update`) and pausing new orders.
  settings: ['read', 'update', 'pause'],
  // F6: `reinstate` gives a suspended partner access back and reopens a rejection (U27, B24).
  partner: ['apply', 'deliver', 'review-application', 'suspend', 'reinstate'],
  // F7: `assign` sends a staff offer, takes an order off a courier and restarts a search.
  delivery: ['dispatch', 'track-any', 'assign', 'confirm-handover'],
  // F10: `read-case` opens the queue and cases; `assign` and `remove-credit` are ADMIN's.
  support: [
    'read-case',
    'decide-refund',
    'resolve-report',
    'assign',
    'remove-credit',
    'ban-member',
  ],
  // F14: `assign` hands a message to someone (ADMIN only); `report` flags a public review.
  contact: ['read', 'update', 'assign'],
  review: ['create', 'moderate', 'report'],
  // F9: a partner reads his own ledger; SUPPORT reads ledgers and records cash; ADMIN adjusts,
  // records payouts (both with step-up) and runs the report and its CSVs.
  earnings: ['read-own', 'read', 'record-cash', 'adjust', 'payout', 'report'],
  // F16: `read` opens the overview; each section needs its own read; `export` its CSVs.
  analytics: ['read', 'read-sales', 'read-service', 'read-campaigns', 'read-couriers', 'export'],
  // F18: the audit log viewer and its export, ADMIN only.
  audit: ['read', 'export'],
  staff: ['assign-role'],
  // Self-service on one's own account and address book.
  account: ['update-own', 'export-own', 'delete-own'],
  address: ['manage-own'],
  // Hearted dishes (F3). The shared demo customer may use them: they hold no personal data.
  favorite: ['manage-own'],
  // F17: one's own inbox and settings (not the kitchen), and the staff Needs attention card.
  notification: ['read-own', 'update-own'],
  attention: ['read'],
} as const;

export const ac = createAccessControl(statements);

/**
 * Everyone manages their own profile, addresses and favorites. Staff accounts are removed by an
 * admin.
 */
const selfService = {
  account: ['update-own', 'export-own'],
  address: ['manage-own'],
  favorite: ['manage-own'],
} as const;
const selfServiceWithDelete = {
  account: ['update-own', 'export-own', 'delete-own'],
  address: ['manage-own'],
  favorite: ['manage-own'],
} as const;

const customer = ac.newRole({
  ...selfServiceWithDelete,
  order: ['create', 'read-own', 'cancel'],
  partner: ['apply'],
  review: ['create', 'report'],
  notification: ['read-own', 'update-own'],
});

const partner = ac.newRole({
  ...selfServiceWithDelete,
  order: ['create', 'read-own', 'cancel'],
  partner: ['apply', 'deliver'],
  review: ['create', 'report'],
  earnings: ['read-own'],
  notification: ['read-own', 'update-own'],
});

const kitchen = ac.newRole({
  ...selfService,
  order: ['read-any', 'update-status', 'refuse'],
  menu: ['update-availability'],
});

const support = ac.newRole({
  ...selfService,
  order: ['read-any', 'cancel', 'refund'],
  partner: ['review-application', 'suspend'],
  delivery: ['track-any', 'assign', 'confirm-handover'],
  support: ['read-case', 'decide-refund', 'resolve-report', 'ban-member'],
  user: ['read-member', 'sign-out'],
  contact: ['read', 'update'],
  review: ['moderate'],
  earnings: ['read', 'record-cash'],
  // F12: support looks codes and their uses up; only an admin changes them (A118.2).
  coupon: ['read', 'read-uses'],
  // F16: the overview's service figures and their CSVs, never money or couriers.
  analytics: ['read', 'read-service', 'export'],
  notification: ['read-own', 'update-own'],
  attention: ['read'],
});

const contentEditor = ac.newRole({
  ...selfService,
  menu: ['read', 'create', 'update'],
  campaign: ['read', 'create', 'update', 'delete'],
  // F12 (A118.1): public codes that are on or scheduled, for the builder; nothing else of coupons.
  coupon: ['pick'],
  blog: ['read', 'create', 'update', 'publish', 'delete'],
  content: ['read', 'update', 'publish'],
  // F16: campaigns and dishes on the overview, with small counts hidden.
  analytics: ['read', 'read-campaigns'],
  notification: ['read-own', 'update-own'],
  attention: ['read'],
});

// Admins get Better Auth's user management, except impersonation.
const admin = ac.newRole({
  ...selfService,
  user: [
    'create',
    'list',
    'set-role',
    'ban',
    'delete',
    'set-password',
    'get',
    'update',
    'read-member',
    'read-staff',
    'ban-staff',
    'lift-ban',
    'change-ban',
    'sign-out',
  ],
  session: ['list', 'revoke', 'delete'],
  // No `refuse`: ADMIN cancels New orders as a staff cancellation (design D14).
  order: ['read-any', 'update-status', 'move-back', 'hand-over', 'cancel', 'refund'],
  menu: ['read', 'create', 'update', 'update-price', 'delete', 'update-availability'],
  coupon: ['read', 'read-uses', 'pick', 'create', 'update', 'delete'],
  campaign: ['read', 'create', 'update', 'delete'],
  blog: ['read', 'create', 'update', 'publish', 'delete'],
  content: ['read', 'update', 'publish', 'publish-legal'],
  settings: ['read', 'update', 'pause'],
  partner: ['review-application', 'suspend', 'reinstate'],
  delivery: ['dispatch', 'track-any', 'assign', 'confirm-handover'],
  support: [
    'read-case',
    'decide-refund',
    'resolve-report',
    'assign',
    'remove-credit',
    'ban-member',
  ],
  contact: ['read', 'update', 'assign'],
  review: ['moderate'],
  earnings: ['read', 'record-cash', 'adjust', 'payout', 'report'],
  analytics: ['read', 'read-sales', 'read-service', 'read-campaigns', 'read-couriers', 'export'],
  audit: ['read', 'export'],
  staff: ['assign-role'],
  notification: ['read-own', 'update-own'],
  attention: ['read'],
});

export const roles = {
  customer,
  partner,
  kitchen,
  support,
  content_editor: contentEditor,
  admin,
} satisfies Record<Role, unknown>;

export type Permission = {
  [K in keyof typeof statements]?: readonly (typeof statements)[K][number][];
};

export function can(role: Role, permission: Permission): boolean {
  return roles[role].authorize(permission).success;
}
