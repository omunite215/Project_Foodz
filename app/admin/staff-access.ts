import 'server-only';
import type { Metadata } from 'next';
import { cache } from 'react';
import { getActor, type UserActor } from '@/server/auth/session';
import { getStaffShell } from '@/server/modules/staff/service';
import type { StaffShell } from '@/server/modules/staff/schema';
import { GATE_TAB_TITLES } from '@/components/admin/gate-text';

/*
 * Staff access for `/admin` pages (F5 design 1.1, A1.10). The layout decides the frame, and
 * every page asks again before it reads anything: a page renders alongside its layout, so it
 * must never rely on the layout having stopped a visitor.
 */

/**
 * The tab title of the storefront's 404 (app/not-found.tsx under the root template). Customers
 * and couriers at a staff address get that page, so its title must not name the screen either
 * (F5 A1.3, F6 A18.3). Absolute: the admin layout's template would add "Foodz Admin".
 */
const STOREFRONT_NOT_FOUND: Metadata = { title: { absolute: 'Page not found | Foodz' } };

/** One read per request, shared by the layout, the page and its metadata. */
export const loadStaffShell = cache((): Promise<StaffShell> => getStaffShell());

export type BoardAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  /** The layout already shows the gate, the 404 or the sign-in redirect. */
  | { kind: 'handledByLayout' }
  /** CONTENT_EDITOR on an order page: "You don't have access to this page" (A1.5). */
  | { kind: 'noAccess' };

/** May this request read the order board and order details? */
export async function boardAccess(): Promise<BoardAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes('orderBoard')) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** A page's tab title, or the gate's when the person can't see the page (design 1.10). */
export async function staffPageMetadata(title: string): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes('orderBoard')) {
    return { title: GATE_TAB_TITLES.noAccess };
  }
  return { title };
}

export type PartnersAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN and CONTENT_EDITOR at a Partners address (F6 A18.2). */
  | { kind: 'noAccess' };

/** May this request read partner applications (F6 A18)? SUPPORT, ADMIN and the demo admin. */
export async function partnersAccess(): Promise<PartnersAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes('partners')) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** A Partners page's tab title, or the gate's (F6 A18.4: never a person's name). */
export async function partnersPageMetadata(title: string): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes('partners')) {
    return { title: GATE_TAB_TITLES.partnersNoAccess };
  }
  return { title };
}

export type LiveMapAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN and CONTENT_EDITOR at the live map (F8 A47.2). */
  | { kind: 'noAccess' };

/** May this request see the live map? SUPPORT, ADMIN and the demo admin (F8 A46.1). */
export async function liveMapAccess(): Promise<LiveMapAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes('liveMap')) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** The live map's tab title, or the gate's. */
export async function liveMapPageMetadata(title: string): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes('liveMap')) {
    return { title: GATE_TAB_TITLES.liveMapNoAccess };
  }
  return { title };
}

export type SupportAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN and CONTENT_EDITOR at a support address (F10 A70.1, design 3.1). */
  | { kind: 'noAccess' };

/** May this request read support cases? SUPPORT, ADMIN and the demo admin (F10 A70.1). */
export async function supportAccess(): Promise<SupportAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes('support')) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** A support page's tab title, or the gate's (never a person's name). */
export async function supportPageMetadata(title: string): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes('support')) {
    return { title: GATE_TAB_TITLES.supportNoAccess };
  }
  return { title };
}

export type PromotionsAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** F12 1.1, 5.1: KITCHEN and SUPPORT at campaigns, KITCHEN and CONTENT_EDITOR at coupons. */
  | { kind: 'noAccess' };

/** May this request read campaigns (`campaigns`) or coupons (`coupons`)? (F12 B3) */
export async function promotionsAccess(screen: 'campaigns' | 'coupons'): Promise<PromotionsAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes(screen)) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/**
 * A campaigns or coupons page's tab title, or the gate's. `adminOnly`: a page only ADMIN (and
 * the demo admin) opens, such as a new coupon, is the gate's for everyone else (N4).
 */
export async function promotionsPageMetadata(
  screen: 'campaigns' | 'coupons',
  title: string,
  { adminOnly = false }: { adminOnly?: boolean } = {},
): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes(screen)) {
    return { title: GATE_TAB_TITLES[`${screen}NoAccess`] };
  }
  if (adminOnly && shell.kind === 'staff' && shell.user.role !== 'admin') {
    return { title: GATE_TAB_TITLES.couponCreateNoAccess };
  }
  return { title };
}

export type UsersAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN and CONTENT_EDITOR at a users address (F11 A100.2, A100.3, design 1.1). */
  | { kind: 'noAccess' };

/** May this request read accounts? SUPPORT, ADMIN and the demo admin (F11 A86.1). */
export async function usersAccess(): Promise<UsersAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes('users')) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** A users page's tab title, or the gate's (A87.1: never a person's name). */
export async function usersPageMetadata(title: string): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes('users')) {
    return { title: GATE_TAB_TITLES.usersNoAccess };
  }
  return { title };
}

export type AdminOnlyAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN, SUPPORT and CONTENT_EDITOR at an ADMIN-only address (F18 C §15.1). */
  | { kind: 'noAccess' };

async function adminScreenAccess(screen: 'auditLog' | 'storeSettings'): Promise<AdminOnlyAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes(screen)) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

export type MenuAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN and SUPPORT at a menu address (F12.5 1.1, A139). */
  | { kind: 'noAccess' };

/** May this request read the menu admin? CONTENT_EDITOR, ADMIN and the demo admin (F12.5 §11). */
export async function menuAccess(): Promise<MenuAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes('menu')) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** May this request read the audit log? ADMIN and the demo admin (F18 §4.1). */
export const auditAccess = () => adminScreenAccess('auditLog');

/** May this request read the store settings? ADMIN and the demo admin (F18 §9). */
export const settingsAccess = () => adminScreenAccess('storeSettings');

/** An ADMIN-only page's tab title, or the gate's. */
export async function adminOnlyPageMetadata(
  screen: 'auditLog' | 'storeSettings',
  title: string,
): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes(screen)) {
    return { title: GATE_TAB_TITLES.adminOnlyNoAccess };
  }
  return { title };
}

/** A menu page's tab title, or the gate's (never a dish's name for someone without access). */
export async function menuPageMetadata(title: string): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes('menu')) {
    return { title: GATE_TAB_TITLES.menuNoAccess };
  }
  return { title };
}

export type InboxAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN and CONTENT_EDITOR at the inbox or review moderation (F14 A184). */
  | { kind: 'noAccess' };

/** May this request read the inbox (`messages`) or moderate reviews (`reviews`)? (F14) */
export async function inboxAccess(screen: 'messages' | 'reviews'): Promise<InboxAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes(screen)) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** An inbox page's tab title, or the gate's (never a sender's name). */
export async function inboxPageMetadata(
  screen: 'messages' | 'reviews',
  title: string,
): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes(screen)) {
    return { title: GATE_TAB_TITLES.messagesNoAccess };
  }
  return { title };
}

export type BlogAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN and SUPPORT at a blog address (F13). */
  | { kind: 'noAccess' };

/** May this request read the blog's staff screens? CONTENT_EDITOR, ADMIN and the demo admin. */
export async function blogAccess(): Promise<BlogAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes('blog')) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** A blog page's tab title, or the gate's (never a post's title for someone without access). */
export async function blogPageMetadata(title: string): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes('blog')) {
    return { title: GATE_TAB_TITLES.blogNoAccess };
  }
  return { title, robots: { index: false, follow: false } };
}

export type ContentAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN and SUPPORT at a site content address (F15). */
  | { kind: 'noAccess' };

/** May this request read site content's staff screens? CONTENT_EDITOR, ADMIN, the demo admin. */
export async function contentAccess(): Promise<ContentAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!shell.screens.includes('content')) return { kind: 'noAccess' };
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** A site content page's tab title, or the gate's. */
export async function contentPageMetadata(title: string): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !shell.screens.includes('content')) {
    return { title: GATE_TAB_TITLES.contentNoAccess };
  }
  return { title, robots: { index: false, follow: false } };
}
