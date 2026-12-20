import type { Channel, SettingAudience } from '@/lib/notifications/categories';
import { categoryRow, defaultOn } from '@/lib/notifications/categories';
import type { KindRule } from '@/lib/notifications/kinds';

/*
 * F17 §1.3: the one check, "may we send this?", for every notice and every email that goes
 * through notify() and deliverEmail(). Pure: the facts come from one read (repo.deliveryFacts).
 * This build has no sending window and no offline wait, so the answers are send or skip.
 */

export interface DeliveryFacts {
  /** False when the account doesn't exist. */
  exists: boolean;
  role: string;
  isDemo: boolean;
  deleted: boolean;
  banned: boolean;
  emailVerified: boolean;
  /** The partner profile's status, or null without one. */
  partnerStatus: string | null;
  /** Stored switches for the kind's audience, keyed `<category>.<channel>`. */
  settings: Record<string, boolean>;
  /** The account's address is on the bounced list. */
  suppressed: boolean;
}

export type NoticeSkip =
  | 'deleted'
  | 'banned'
  | 'not-staff'
  | 'role'
  | 'not-partner'
  | 'not-sent'
  | 'switched-off';
export type EmailSkip =
  | 'deleted'
  | 'demo'
  | 'banned'
  | 'not-staff'
  | 'role'
  | 'not-sent'
  | 'switched-off'
  | 'unconfirmed'
  | 'suppressed';

export type NoticeDecision = { outcome: 'save' } | { outcome: 'skip'; reason: NoticeSkip };
export type EmailDecision = { outcome: 'send' } | { outcome: 'skip'; reason: EmailSkip };

const STAFF = new Set(['kitchen', 'support', 'content_editor', 'admin']);

/** The settings audience a kind's switch lives under (`account` kinds have no switch). */
const settingAudience = (kind: KindRule): SettingAudience | null =>
  kind.audience === 'account' ? null : kind.audience;

/** A switch's value: stored, else the category's default. */
export function switchOn(kind: KindRule, facts: DeliveryFacts, channel: Channel): boolean {
  const stored = facts.settings[`${kind.category}.${channel}`];
  if (stored !== undefined) return stored;
  const audience = settingAudience(kind);
  const row = audience ? categoryRow(audience, kind.category) : undefined;
  return row ? defaultOn(row, channel) : true;
}

function staffRefusal(kind: KindRule, facts: DeliveryFacts): 'not-staff' | 'role' | null {
  if (kind.audience !== 'staff') return null;
  if (!STAFF.has(facts.role)) return 'not-staff';
  if (kind.roles && !(kind.roles as readonly string[]).includes(facts.role)) return 'role';
  return null;
}

/** Notices, in order (§1.3): deleted, banned, staff, partner, never, switched off. */
const skip = (reason: NoticeSkip): NoticeDecision => ({ outcome: 'skip', reason });
const skipEmail = (reason: EmailSkip): EmailDecision => ({ outcome: 'skip', reason });

export function decideNotice(kind: KindRule, facts: DeliveryFacts): NoticeDecision {
  if (!facts.exists || facts.deleted) return skip('deleted');
  if (facts.banned) return skip('banned');
  const staff = staffRefusal(kind, facts);
  if (staff) return skip(staff);
  if (kind.audience === 'partner' && !facts.partnerStatus) return skip('not-partner');
  if (kind.app === 'never') return skip('not-sent');
  if (kind.app === 'switch' && !switchOn(kind, facts, 'app')) return skip('switched-off');
  return { outcome: 'save' };
}

/**
 * Emails, in order (§1.3): deleted, demo (every kind, always), banned unless `toBanned`, staff,
 * never, switched off (rechecked at send time), offers to an unconfirmed address, and a
 * bounced address unless the person just asked for it.
 */
export function decideEmail(kind: KindRule, facts: DeliveryFacts): EmailDecision {
  if (!facts.exists || facts.deleted) return skipEmail('deleted');
  if (facts.isDemo) return skipEmail('demo');
  if (facts.banned && !kind.toBanned) return skipEmail('banned');
  const staff = staffRefusal(kind, facts);
  if (staff) return skipEmail(staff);
  if (kind.email === 'never') return skipEmail('not-sent');
  if (kind.email === 'switch' && !switchOn(kind, facts, 'email')) return skipEmail('switched-off');
  if (kind.category === 'offers' && !facts.emailVerified) return skipEmail('unconfirmed');
  if (facts.suppressed && !kind.askedFor) return skipEmail('suppressed');
  return { outcome: 'send' };
}
