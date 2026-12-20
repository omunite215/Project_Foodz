import type { OrderStatus } from '@/server/db/enums';
import type { OrderNoticeStatus } from '@/server/modules/orders/progress-schema';

/**
 * Payloads of the realtime events the server publishes. Events carry only what the screen
 * needs; anything sensitive is fetched through the normal, authorized data layer. Order events
 * carry ids, status, version and time only: no names, contact details, notes, reasons or
 * amounts (F5 A12.7, S6.8).
 */

/**
 * An order changed. `version` is the order's version after the change: a lower one than the
 * screen already holds is old and is ignored, and the same one is a repeat (A12.5, S3.7).
 * `at` is the server's time of the change (the step time for a status change).
 */
export interface OrderChangedEvent {
  orderId: string;
  status: OrderStatus;
  version: number;
  at: string;
}

/**
 * A notification saved for the user, on `private-user-{id}`. Order notices (F5 S6.1) say which
 * order and step they are about, so the order notice can stay off that order's page and the
 * orders list without reading the link.
 */
export type NotificationCreatedEvent = {
  id: string;
  title: string;
  body: string;
  link: string | null;
  /** F17: the inbox it belongs to and its type, so a bell and an open list can add it. */
  audience?: 'customer' | 'partner' | 'staff' | 'account';
  type?: string;
  createdAt?: string;
} & (
  | { kind: 'general' }
  | {
      kind: 'order';
      orderId: string;
      orderNumber: string;
      status: OrderNoticeStatus;
    }
  /**
   * Partner news (F6 design 11): the pending screen acts on `type` without reading the text.
   * Bodies never carry a reviewer's reason or message (design D23).
   */
  | { kind: 'partner'; type: PartnerNoticeType }
);

export const PARTNER_NOTICE_TYPES = [
  'partner.application-received',
  'partner.sent-back',
  'partner.approved',
  'partner.rejected',
  'partner.reopened',
  'partner.suspended',
  'partner.reinstated',
  'partner.offline-no-location',
  'partner.offline-kitchen-closed',
  // F7 P25.2.
  'partner.offline-missed-offers',
  // F9: staff recorded cash, an adjustment or a payout (never naming them).
  'earnings.cash-recorded',
  'earnings.adjusted',
  'earnings.payout-recorded',
  // F10: support answered one of his reports; a warning from a customer report (P68, P69).
  'support.report-closed',
  'support.warning',
] as const;
export type PartnerNoticeType = (typeof PARTNER_NOTICE_TYPES)[number];

/** Why a partner's online state changed (F6 B10, design "[BE] needs"). */
export type PartnerAvailabilityReason =
  | 'self'
  | 'no-location'
  | 'kitchen-closed'
  | 'other-device'
  | 'suspended'
  | 'signed-out'
  | 'demo-other-visitor'
  // F7 P25.2: three automatic offers in a row shown on the phone and not answered.
  | 'missed-offers'
  // F11 X3.1: the account was banned (the phone shows only "You've been signed out").
  | 'banned';

/**
 * On `private-partner-{id}`: the partner went online or offline. `changeId` matches the one in
 * the answer to the request that caused it, so the device that asked ignores its own echo; every
 * other device follows it. No position, no personal data, no reason text.
 */
export interface PartnerAvailabilityChangedEvent {
  online: boolean;
  reason: PartnerAvailabilityReason;
  changeId: string;
  at: string;
}

/**
 * On `private-partner-{id}`: approved, suspended or reinstated. A suspension stops location at
 * once, before anything is drawn (design 5.9). Applicants hear decisions through
 * `notification.created`, since they aren't partners yet (B10).
 */
export interface PartnerStatusChangedEvent {
  status: 'APPROVED' | 'SUSPENDED';
  at: string;
}

/** F7: an offer was made to this partner. `expiresAt` is the database's clock. */
export interface OfferCreatedEvent {
  offerId: string;
  expiresAt: string;
}

/** F7: why an offer ended, so the phone picks the right notice (design 1.7). */
export interface OfferEndedEvent {
  offerId: string;
  why:
    | 'expired'
    | 'declined'
    | 'withdrawn-order'
    | 'withdrawn-staff'
    | 'taken'
    | 'withdrawn-offline';
}

/** F7: the delivery of an order changed. `version` orders events as F5's do. */
export interface DeliveryChangedEvent {
  orderId: string;
  status: 'SEARCHING' | 'ASSIGNED' | 'AT_RESTAURANT' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';
  version: number;
  at: string;
  /**
   * F8, on the partner's own channel only: why staff changed his delivery, so the phone picks
   * the right words (design 2.9, 2.10). Never on the order or ops channels.
   */
  notice?: 'askedToWait' | 'confirmed' | 'cancelledBringBack' | 'markedDelivered';
}

/** F7 (A35.1): a partner went online or offline; boards read the new count themselves. */
export interface CouriersChangedEvent {
  at: string;
}

/** F17: read state changed in another tab or device (marked by id, or all up to a time). */
export interface NotificationReadEvent {
  surface: 'store' | 'staff' | 'partner';
  ids?: string[];
  upTo?: string;
}

export type MenuChangeKind =
  | 'created'
  | 'saved'
  | 'price'
  | 'put-on'
  | 'hidden'
  | 'put-back'
  | 'deleted'
  | 'sold-out'
  | 'back-on'
  | 'order'
  | 'undone';

export interface MenuChangedEvent {
  dishId: string | null;
  cuisine: 'KOREAN' | 'THAI' | 'VIETNAMESE' | null;
  kind: MenuChangeKind;
  version: number | null;
  at: string;
}

export interface RealtimeEvents {
  'notification.created': NotificationCreatedEvent;
  'notification.read': NotificationReadEvent;
  /**
   * On `private-order-{id}` (the order page) and `private-user-{customerId}` (the orders list
   * and the order notice): every change of status or payment of that order.
   */
  'order.status-changed': OrderChangedEvent;
  /**
   * On `private-ops`: an order joined the board (placed or paid), changed on it, or left it
   * (cancelled, delivered). Orders waiting for payment or failed are never published here.
   */
  'order.board-changed': OrderChangedEvent;
  'partner.availability-changed': PartnerAvailabilityChangedEvent;
  'partner.status-changed': PartnerStatusChangedEvent;
  /** F7, on `private-partner-{id}`: an offer for this partner; the card fetches the rest (P33.3). */
  'offer.created': OfferCreatedEvent;
  /** F7, on `private-partner-{id}`: the offer ended without this phone's answer (P24). */
  'offer.ended': OfferEndedEvent;
  /**
   * F7, on `private-ops`, `private-order-{id}` and the assigned (or released) partner's channel:
   * the order's delivery changed (A34.4, S5.1, W11.1). Names, phones, positions and distances
   * are fetched through the authorized data layer, never sent here.
   */
  'delivery.changed': DeliveryChangedEvent;
  /** F7, on `private-ops`: a partner went online or offline; the boards' couriers chip (A35.1). */
  'couriers.changed': CouriersChangedEvent;
  /** On `private-ops`: "86 it" from any board (design 4.3). */
  'menu.availability-changed': { dishId: string; available: boolean; at: string };
  /** F12.5, on `private-ops`: a dish left the menu (hidden or deleted); the kitchen's lists drop it. */
  'menu.dish-left': { dishId: string; at: string };
  /** F12.5, on `private-ops`: a dish came on the menu (put on or put back). */
  'menu.dish-back': { dishId: string; at: string };
  /**
   * F12.5, on `private-menu`: a dish or a tab's order changed. Ids, kinds, versions and instants
   * only (H14.1); open lists refetch the row, which says who changed it.
   */
  'menu.changed': MenuChangedEvent;
  /**
   * F8, on `private-track-{orderId}` only (not the order channel, which staff can watch): the
   * courier's latest accepted point, at most every 4 s, picked up to delivered (L2.1).
   */
  'courier.location': {
    orderId: string;
    lat: number;
    lng: number;
    heading: number | null;
    at: string;
  };
  /**
   * F8, on `private-ops-map` or `private-ops-map-demo`: an online courier's point, at most every
   * 10 s and at once on a state change (L3.1). No name, phone or address (L9.2).
   */
  'courier.position': {
    partnerId: string;
    lat: number;
    lng: number;
    heading: number | null;
    state:
      | 'free'
      | 'offered'
      | 'toKitchen'
      | 'atKitchen'
      | 'delivering'
      | 'noAnswer'
      | 'problem'
      | 'locked';
    at: string;
  };
  /**
   * F9, on `private-partner-{id}`: his ledger or goal changed. No amounts (P60.2): the app
   * fetches the figures.
   */
  'earnings.changed': { at: string };
  /** F8, on `private-ops-map-demo`: the demo run started, moved on or ended (A54). */
  'demo.run-changed': { running: boolean; endsAt: string | null; at: string };
  /**
   * F10, on `private-support` (or `private-support-demo` for demo cases): a case was filed or
   * changed. No text, names or amounts (Q4.2); the queue, the badge and the banner refetch.
   */
  'support.changed': { caseId: string; kind: string; urgent: boolean; at: string };
  /** F10, on `private-order-{id}`: the order's help card changed; the page refetches. */
  'help.changed': { at: string };
  /** F10, on `private-partner-{id}`: one of his reports or notices changed. */
  'report.changed': { at: string };
  /**
   * F11, on `private-user-{id}` (and `private-partner-{id}` for a courier): this account's
   * sessions ended (a ban, a role change, staff's sign-out everywhere). No reason and no text
   * (Y3.1); open screens show the signed-out notice.
   */
  'session.ended': { at: string };
  /** F11, on `private-users` or `private-users-staff`: one account's row changed; lists refetch it. */
  'users.changed': { id: string; at: string };
  /**
   * F12, on `private-campaigns`: a campaign was saved, scheduled, started, ended, paused, resumed
   * or deleted, or the code it shows was switched or changed (`coupon`: content editors don't hear
   * the coupon channel). Ids, kinds and instants only (Z17); open lists and the builder refetch.
   */
  'campaigns.changed': {
    id: string;
    kind: 'saved' | 'scheduled' | 'started' | 'ended' | 'paused' | 'resumed' | 'deleted' | 'coupon';
    version: number;
    at: string;
  };
  /** F12, on `private-coupons`: a coupon was saved, switched, deleted or used up. */
  'coupons.changed': {
    id: string;
    kind: 'saved' | 'switched' | 'deleted' | 'used-up';
    version: number;
    at: string;
  };
}

export type RealtimeEventName = keyof RealtimeEvents;
