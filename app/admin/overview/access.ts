import 'server-only';
import type { Metadata } from 'next';
import { can } from '@/server/auth/roles';
import { getActor, type UserActor } from '@/server/auth/session';
import type { StaffShell } from '@/server/modules/staff/schema';
import { GATE_TAB_TITLES } from '@/components/admin/gate-text';
import { loadStaffShell } from '../staff-access';

/*
 * Who reads the overview (F16 A214.1): ADMIN, the demo admin, SUPPORT and CONTENT_EDITOR, who
 * hold `analytics: read`; each sees only the sections their reads allow. KITCHEN gets the
 * no-access page; customers, partners, guests and staff without two-factor are handled by the
 * `/admin` layout. Every section's read checks its own permission again on the server.
 */

/** The storefront 404's own title, so the page's name never shows to a customer or partner. */
const STOREFRONT_NOT_FOUND: Metadata = { title: { absolute: 'Page not found | Foodz' } };

export const OVERVIEW_TITLE = 'Overview';

export type OverviewAccess =
  | { kind: 'allowed'; actor: UserActor; shell: Extract<StaffShell, { kind: 'staff' }> }
  | { kind: 'handledByLayout' }
  /** KITCHEN goes back to the board. */
  | { kind: 'noAccess'; back: 'board' | null };

export async function overviewAccess(): Promise<OverviewAccess> {
  const shell = await loadStaffShell();
  if (shell.kind !== 'staff') return { kind: 'handledByLayout' };
  if (!can(shell.user.role, { analytics: ['read'] })) {
    return { kind: 'noAccess', back: shell.screens.includes('orderBoard') ? 'board' : null };
  }
  const actor = await getActor();
  if (actor.kind !== 'user') return { kind: 'handledByLayout' };
  return { kind: 'allowed', actor, shell };
}

/** The overview's tab title, or the gate's. */
export async function overviewMetadata(): Promise<Metadata> {
  const shell = await loadStaffShell();
  if (shell.kind === 'notStaff') return STOREFRONT_NOT_FOUND;
  if (shell.kind === 'twoFactorRequired') return { title: GATE_TAB_TITLES.twoFactor };
  if (shell.kind === 'staff' && !can(shell.user.role, { analytics: ['read'] })) {
    return { title: GATE_TAB_TITLES.noAccess };
  }
  return { title: OVERVIEW_TITLE };
}
