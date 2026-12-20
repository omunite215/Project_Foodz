/**
 * Realtime channel names, shared by the server (publishing, authorizing) and the browser
 * (subscribing). Every channel is private: the server decides who may subscribe.
 */

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SCOPED = new RegExp(`^private-(order|user|partner|track)-(${UUID})$`);

export const channels = {
  /** Status and courier location for one order: its customer, its courier and operations staff. */
  order: (orderId: string) => `private-order-${orderId}`,
  /** Notifications for one user. */
  user: (userId: string) => `private-user-${userId}`,
  /** Delivery offers for one partner. */
  partner: (partnerId: string) => `private-partner-${partnerId}`,
  /** Every order and courier, for the kitchen board and the live ops map. */
  ops: 'private-ops',
  /**
   * F8 (L10.4): a demo run's orders and deliveries, for demo staff only. Real staff never hear
   * about a demo run; the demo admin listens here as well as on `private-ops`.
   */
  opsDemo: 'private-ops-demo',
  /**
   * F8: the courier's live position for one order, from pickup to delivery. The order's customer
   * only: never staff, never a partner (L2, L9; positions for staff go on the map channels).
   */
  track: (orderId: string) => `private-track-${orderId}`,
  /** F8: real couriers' positions, for non-demo SUPPORT and ADMIN with two-factor (L3.1). */
  opsMap: 'private-ops-map',
  /** F8: demo couriers' positions, for demo accounts only (L3.2). */
  opsMapDemo: 'private-ops-map-demo',
  /** F10: the support queue, for non-demo SUPPORT and ADMIN with two-factor (Q4.2). */
  support: 'private-support',
  /** F10: demo cases only, for the demo admin (Q4.2). */
  supportDemo: 'private-support-demo',
  /** F11: customer, applicant and partner accounts changed (SUPPORT, ADMIN, the demo admin). */
  users: 'private-users',
  /** F11: staff accounts changed (ADMIN and the demo admin; never SUPPORT, U16). */
  usersStaff: 'private-users-staff',
  /** F12: campaigns changed (CONTENT_EDITOR, ADMIN, the demo admin; never SUPPORT). */
  campaigns: 'private-campaigns',
  /** F12: coupons changed (SUPPORT, ADMIN, the demo admin; never CONTENT_EDITOR). */
  coupons: 'private-coupons',
  /** F12.5: dishes changed (CONTENT_EDITOR, ADMIN, the demo admin; never KITCHEN or SUPPORT). */
  menu: 'private-menu',
} as const;

export type ParsedChannel =
  | { kind: 'order' | 'user' | 'partner' | 'track'; id: string }
  | {
      kind:
        | 'ops'
        | 'opsDemo'
        | 'opsMap'
        | 'opsMapDemo'
        | 'support'
        | 'supportDemo'
        | 'users'
        | 'usersStaff'
        | 'campaigns'
        | 'coupons'
        | 'menu';
    };

/** Returns null for anything that is not exactly one of the channels above. */
export function parseChannel(name: string): ParsedChannel | null {
  if (name === channels.ops) return { kind: 'ops' };
  if (name === channels.opsDemo) return { kind: 'opsDemo' };
  if (name === channels.opsMap) return { kind: 'opsMap' };
  if (name === channels.opsMapDemo) return { kind: 'opsMapDemo' };
  if (name === channels.support) return { kind: 'support' };
  if (name === channels.supportDemo) return { kind: 'supportDemo' };
  if (name === channels.users) return { kind: 'users' };
  if (name === channels.usersStaff) return { kind: 'usersStaff' };
  if (name === channels.campaigns) return { kind: 'campaigns' };
  if (name === channels.coupons) return { kind: 'coupons' };
  if (name === channels.menu) return { kind: 'menu' };
  const match = SCOPED.exec(name);
  const kind = match?.[1];
  const id = match?.[2];
  if ((kind !== 'order' && kind !== 'user' && kind !== 'partner' && kind !== 'track') || !id) {
    return null;
  }
  return { kind, id };
}

/*
 * F11 (Y3.2): every private channel is renewed every 30 seconds. The server publishes only on
 * the current period's name (`private-ops.e1234`) and authorises a subscription only for the
 * period before, the current one and the next. A client whose sessions ended can't authorise
 * the next name, so within 60 seconds it hears nothing more, whatever its code does. Clients
 * subscribe to the next name a little before each change and leave the old one a little after,
 * so clocks a few seconds apart lose nothing.
 */
export const CHANNEL_PERIOD_MS = 30_000;
/** How early a client joins the next period's name, and how long it keeps the last one. */
export const CHANNEL_OVERLAP_MS = 10_000;

export const channelPeriod = (atMs: number) => Math.floor(atMs / CHANNEL_PERIOD_MS);

export const periodChannel = (channel: string, period: number) => `${channel}.e${period}`;

/** The channel and period of a period name; null for anything else. */
export function splitPeriod(name: string): { channel: string; period: number } | null {
  const match = /^(.+)\.e(\d{1,12})$/.exec(name);
  if (!match?.[1] || !match[2]) return null;
  return { channel: match[1], period: Number(match[2]) };
}

/** Whether a subscription to `period` may be authorised now: the last, current or next one. */
export function periodAllowed(period: number, nowMs: number) {
  const current = channelPeriod(nowMs);
  return period >= current - 1 && period <= current + 1;
}
