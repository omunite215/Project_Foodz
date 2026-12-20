import 'server-only';
import { parseChannel } from '@/lib/realtime/channels';
import { can, isStaff, type Role } from '@/server/auth/roles';
import { runAs } from '@/server/db/context';
import { isDemoRunOrder, isOrderVisible, isOwnOrder, partnerIdOfUser } from './repo';

export interface Subscriber {
  userId: string;
  role: Role;
  isDemo: boolean;
  twoFactorEnabled: boolean;
}

/** Operations staff (kitchen, support, admin) who may watch every order. */
function isOperations(subscriber: Subscriber) {
  if (!isStaff(subscriber.role) || !can(subscriber.role, { order: ['read-any'] })) return false;
  // Same rule as requirePermission: staff need two-factor; the read-only demo admin may watch.
  return subscriber.twoFactorEnabled || subscriber.isDemo;
}

/** Decides whether a signed-in user may subscribe to a realtime channel. Deny by default. */
export async function canSubscribe(subscriber: Subscriber, channelName: string): Promise<boolean> {
  const channel = parseChannel(channelName);
  if (!channel) return false;

  switch (channel.kind) {
    case 'user':
      return channel.id === subscriber.userId;
    case 'ops':
      return isOperations(subscriber);
    case 'opsDemo':
      // F8 L10.4: a demo run's orders, for demo staff only.
      return isOperations(subscriber) && subscriber.isDemo;
    case 'partner': {
      if (subscriber.role !== 'partner') return false;
      const partnerId = await runAs(actorOf(subscriber), (ctx) =>
        partnerIdOfUser(ctx, subscriber.userId),
      );
      return partnerId === channel.id;
    }
    case 'order':
      if (isStaff(subscriber.role)) {
        if (!isOperations(subscriber)) return false;
        // F8 L10.4: a demo run's order is for demo staff (and its own customer) only.
        return (
          subscriber.isDemo ||
          !(await runAs(actorOf(subscriber), (ctx) => isDemoRunOrder(ctx, channel.id)))
        );
      }
      // F8 L9.1: partners stay off order channels; a partner's own order as a customer is fine.
      if (subscriber.role === 'partner') {
        return runAs(actorOf(subscriber), (ctx) => isOwnOrder(ctx, channel.id, subscriber.userId));
      }
      return runAs(actorOf(subscriber), (ctx) => isOrderVisible(ctx, channel.id));
    case 'track':
      // F8 L2: the courier's live position goes to the order's customer only, never staff.
      if (isStaff(subscriber.role)) return false;
      return runAs(actorOf(subscriber), (ctx) => isOwnOrder(ctx, channel.id, subscriber.userId));
    case 'opsMap':
      // F8 L3.1: real couriers for non-demo support and admin with two-factor; never the kitchen.
      return (
        isStaff(subscriber.role) &&
        can(subscriber.role, { delivery: ['track-any'] }) &&
        !subscriber.isDemo &&
        subscriber.twoFactorEnabled
      );
    case 'opsMapDemo':
      // F8 L3.2: demo couriers for demo staff only.
      return (
        isStaff(subscriber.role) &&
        can(subscriber.role, { delivery: ['track-any'] }) &&
        subscriber.isDemo
      );
    case 'support':
      // F10 Q4.2: real cases for non-demo support and admin with two-factor; never the kitchen.
      return (
        isStaff(subscriber.role) &&
        can(subscriber.role, { support: ['read-case'] }) &&
        !subscriber.isDemo &&
        subscriber.twoFactorEnabled
      );
    case 'supportDemo':
      // F10 Q4.2: demo cases for the demo admin only.
      return (
        isStaff(subscriber.role) &&
        can(subscriber.role, { support: ['read-case'] }) &&
        subscriber.isDemo
      );
    case 'users':
      // F11 A86.8: account rows for whoever reads the user list; ids only.
      return (
        can(subscriber.role, { user: ['read-member'] }) &&
        (subscriber.isDemo || subscriber.twoFactorEnabled)
      );
    case 'usersStaff':
      // F11 U16: staff rows for ADMIN and the demo admin only, never SUPPORT.
      return (
        can(subscriber.role, { user: ['read-staff'] }) &&
        (subscriber.isDemo || subscriber.twoFactorEnabled)
      );
    case 'campaigns':
      // F12 (Z17): campaign staff with two-factor, or the demo admin; never SUPPORT or KITCHEN.
      return (
        can(subscriber.role, { campaign: ['read'] }) &&
        (subscriber.isDemo || subscriber.twoFactorEnabled)
      );
    case 'coupons':
      // F12 (Z17): coupon readers with two-factor, or the demo admin; never CONTENT_EDITOR.
      return (
        can(subscriber.role, { coupon: ['read'] }) &&
        (subscriber.isDemo || subscriber.twoFactorEnabled)
      );
    case 'menu':
      // F12.5 (§13): the menu admin's readers with two-factor, or the demo admin; never the
      // kitchen or support.
      return (
        can(subscriber.role, { menu: ['read'] }) &&
        (subscriber.isDemo || subscriber.twoFactorEnabled)
      );
    default:
      return false;
  }
}

const actorOf = (subscriber: Subscriber) =>
  ({
    kind: 'user',
    userId: subscriber.userId,
    role: subscriber.role,
    isDemo: subscriber.isDemo,
  }) as const;
