/*
 * The staff gates' headings and tab titles (F5 design 1.8, 1.10), outside the client component
 * so the server's page metadata can use them.
 */

export type GateKind =
  | 'twoFactor'
  | 'noAccess'
  | 'nothingHere'
  | 'notFound'
  /** F6 A18.2: KITCHEN and CONTENT_EDITOR at a Partners address. */
  | 'partnersNoAccess'
  /** F6 A20.1: an unknown, non-UUID or withdrawn application. */
  | 'applicationNotFound'
  /** F8 A47.2: KITCHEN and CONTENT_EDITOR at the live map's address. */
  | 'liveMapNoAccess'
  /** F10 design 3.1: KITCHEN and CONTENT_EDITOR at a support address. */
  | 'supportNoAccess'
  /** F10: an unknown case number. */
  | 'caseNotFound'
  /** F11 1.1: KITCHEN and CONTENT_EDITOR at a users address. */
  | 'usersNoAccess'
  /** F11 2.11: an unknown or deleted account. */
  | 'accountNotFound'
  /** F12 1.1: KITCHEN and SUPPORT at a campaigns address. */
  | 'campaignsNoAccess'
  /** F12 5.1: KITCHEN and CONTENT_EDITOR at a coupons address. */
  | 'couponsNoAccess'
  /** F12 6.1: SUPPORT at a new coupon, which only ADMIN creates (staff acceptance N4). */
  | 'couponCreateNoAccess'
  /** F12 2.14: an unknown or deleted campaign. */
  | 'campaignNotFound'
  /** F12 6.1: an unknown or deleted coupon (and every store-credit id). */
  | 'couponNotFound'
  /** F18 C §15.1: anyone but ADMIN at the audit log or the store settings. */
  | 'adminOnlyNoAccess'
  /** F18 C §4.5: one 404 for every entry that can't be shown. */
  | 'entryNotFound'
  /** F12.5 1.1: KITCHEN and SUPPORT at a menu address. */
  | 'menuNoAccess'
  /** F12.5 3.15: an unknown or deleted dish. */
  | 'dishNotFound'
  /** F13: KITCHEN and SUPPORT at a blog address. */
  | 'blogNoAccess'
  /** F13: an unknown post. */
  | 'postNotFound'
  /** F14: KITCHEN and CONTENT_EDITOR at the inbox or review moderation. */
  | 'messagesNoAccess'
  /** F14: an unknown message, or one the demo admin may not read. */
  | 'messageNotFound'
  /** F15: KITCHEN and SUPPORT at a site content address. */
  | 'contentNoAccess'
  /** F15: an address under /admin/content that isn't one of the eight items. */
  | 'contentItemNotFound';

export const GATE_TITLES: Record<GateKind, string> = {
  twoFactor: 'Two-factor sign-in needed',
  noAccess: "You don't have access to this page",
  nothingHere: 'Nothing here yet',
  notFound: 'Order not found',
  partnersNoAccess: "You don't have access to this page",
  applicationNotFound: 'Application not found',
  liveMapNoAccess: 'No access',
  supportNoAccess: 'No access',
  caseNotFound: 'Case not found',
  usersNoAccess: "You don't have access to this page",
  accountNotFound: 'Account not found',
  campaignsNoAccess: "You don't have access to this page",
  couponsNoAccess: "You don't have access to this page",
  couponCreateNoAccess: "You don't have access to this page",
  campaignNotFound: 'Campaign not found',
  couponNotFound: 'Coupon not found',
  adminOnlyNoAccess: "You don't have access to this page",
  entryNotFound: "We couldn't find that entry",
  menuNoAccess: "You don't have access to this page",
  dishNotFound: 'Dish not found',
  blogNoAccess: "You don't have access to this page",
  postNotFound: 'Post not found',
  messagesNoAccess: "You don't have access to this page",
  messageNotFound: 'Message not found',
  contentNoAccess: "You don't have access to this page",
  contentItemNotFound: 'Page not found',
};

/** Before " | Foodz Admin". */
export const GATE_TAB_TITLES: Record<GateKind, string> = {
  twoFactor: 'Two-factor sign-in needed',
  noAccess: 'No access',
  nothingHere: 'Staff tools',
  notFound: 'Order not found',
  partnersNoAccess: 'No access',
  applicationNotFound: 'Application not found',
  liveMapNoAccess: 'No access',
  supportNoAccess: 'No access',
  caseNotFound: 'Case not found',
  usersNoAccess: 'No access',
  accountNotFound: 'Account not found',
  campaignsNoAccess: 'No access',
  couponsNoAccess: 'No access',
  couponCreateNoAccess: 'No access',
  campaignNotFound: 'Campaign not found',
  couponNotFound: 'Coupon not found',
  adminOnlyNoAccess: 'No access',
  entryNotFound: 'Entry not found',
  menuNoAccess: 'No access',
  dishNotFound: 'Dish not found',
  blogNoAccess: 'No access',
  postNotFound: 'Post not found',
  messagesNoAccess: 'No access',
  messageNotFound: 'Message not found',
  contentNoAccess: 'No access',
  contentItemNotFound: 'Page not found',
};
