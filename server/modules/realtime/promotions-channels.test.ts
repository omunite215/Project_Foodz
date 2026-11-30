import { describe, expect, it } from 'vitest';
import { channels } from '@/lib/realtime/channels';
import type { Role } from '@/server/auth/roles';
import { canSubscribe } from './service';

/* F12 (§17): each role hears only its kind of promotion change. */

const who = (role: Role, options: { isDemo?: boolean; twoFactorEnabled?: boolean } = {}) => ({
  userId: '00000000-0000-7000-8000-000000000001',
  role,
  isDemo: options.isDemo ?? false,
  twoFactorEnabled: options.twoFactorEnabled ?? true,
});

const hears = async (role: Role, options?: { isDemo?: boolean; twoFactorEnabled?: boolean }) => [
  await canSubscribe(who(role, options), channels.campaigns),
  await canSubscribe(who(role, options), channels.coupons),
];

describe('campaign and coupon channels', () => {
  it('lets campaign staff hear campaigns and coupon staff hear coupons, never the other way', async () => {
    expect(await hears('content_editor')).toEqual([true, false]);
    expect(await hears('support')).toEqual([false, true]);
    expect(await hears('admin')).toEqual([true, true]);
    expect(await hears('admin', { isDemo: true, twoFactorEnabled: false })).toEqual([true, true]);
    expect(await hears('kitchen')).toEqual([false, false]);
    expect(await hears('customer')).toEqual([false, false]);
    expect(await hears('partner')).toEqual([false, false]);
    expect(await hears('admin', { twoFactorEnabled: false })).toEqual([false, false]);
  });
});
