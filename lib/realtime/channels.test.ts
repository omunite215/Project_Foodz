import { describe, expect, it } from 'vitest';
import {
  CHANNEL_PERIOD_MS,
  channelPeriod,
  channels,
  parseChannel,
  periodAllowed,
  periodChannel,
  splitPeriod,
} from './channels';

const ID = '0196a1b2-0000-7000-8000-000000000001';

describe('the F8 channels', () => {
  const id = '018f0000-0000-7000-8000-000000001042';
  it('names and parses the tracking and map channels, and nothing near them', () => {
    expect(parseChannel(channels.track(id))).toEqual({ kind: 'track', id });
    expect(parseChannel(channels.opsMap)).toEqual({ kind: 'opsMap' });
    expect(parseChannel(channels.opsMapDemo)).toEqual({ kind: 'opsMapDemo' });
    expect(parseChannel('private-ops-map-real')).toBeNull();
    expect(parseChannel(`private-track-${id}x`)).toBeNull();
  });
});

describe('parseChannel', () => {
  it('recognises every channel the app publishes on', () => {
    expect(parseChannel(channels.order(ID))).toEqual({ kind: 'order', id: ID });
    expect(parseChannel(channels.user(ID))).toEqual({ kind: 'user', id: ID });
    expect(parseChannel(channels.partner(ID))).toEqual({ kind: 'partner', id: ID });
    expect(parseChannel(channels.ops)).toEqual({ kind: 'ops' });
    expect(parseChannel(channels.opsDemo)).toEqual({ kind: 'opsDemo' });
  });

  it.each([
    `public-order-${ID}`,
    `presence-order-${ID}`,
    `private-order-${ID.toUpperCase()}`,
    `private-order-${ID}-extra`,
    `private-order-${ID};private-ops`,
    `private-orders-${ID}`,
    'private-order-',
    'private-order-../../ops',
    'private-ops-extra',
    `private-encrypted-order-${ID}`,
    '',
  ])('rejects %j', (name) => {
    expect(parseChannel(name)).toBeNull();
  });
});

describe('channel periods (F11 Y3.2)', () => {
  it('names, splits and limits period names', () => {
    const at = 1000 * CHANNEL_PERIOD_MS + 5;
    expect(channelPeriod(at)).toBe(1000);
    expect(periodChannel(channels.ops, 1000)).toBe('private-ops.e1000');
    expect(splitPeriod('private-ops.e1000')).toEqual({ channel: 'private-ops', period: 1000 });
    expect(splitPeriod(`private-user-${ID}.e7`)).toEqual({ channel: channels.user(ID), period: 7 });
    expect(splitPeriod('private-ops')).toBeNull();
    expect(splitPeriod('private-ops.e')).toBeNull();
    expect(splitPeriod('private-ops.ex1')).toBeNull();
    expect([999, 1000, 1001].map((p) => periodAllowed(p, at))).toEqual([true, true, true]);
    expect([998, 1002].map((p) => periodAllowed(p, at))).toEqual([false, false]);
  });

  it('names the F11 user list channels', () => {
    expect(parseChannel(channels.users)).toEqual({ kind: 'users' });
    expect(parseChannel(channels.usersStaff)).toEqual({ kind: 'usersStaff' });
  });

  it('names the F12 campaign and coupon channels', () => {
    expect(parseChannel(channels.campaigns)).toEqual({ kind: 'campaigns' });
    expect(parseChannel(channels.coupons)).toEqual({ kind: 'coupons' });
  });
});
