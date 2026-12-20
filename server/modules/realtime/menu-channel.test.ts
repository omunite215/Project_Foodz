import { describe, expect, it } from 'vitest';
import { channels, parseChannel } from '@/lib/realtime/channels';
import type { Role } from '@/server/auth/roles';
import { canSubscribe } from './service';

/* F12.5 (§13): the menu admin's channel is for its readers, never the kitchen or support. */

const who = (role: Role, options: { isDemo?: boolean; twoFactorEnabled?: boolean } = {}) => ({
  userId: '00000000-0000-7000-8000-000000000001',
  role,
  isDemo: options.isDemo ?? false,
  twoFactorEnabled: options.twoFactorEnabled ?? true,
});

const hears = (role: Role, options?: { isDemo?: boolean; twoFactorEnabled?: boolean }) =>
  canSubscribe(who(role, options), channels.menu);

describe('the menu channel', () => {
  it('is parsed by its exact name only', () => {
    expect(parseChannel('private-menu')).toEqual({ kind: 'menu' });
    expect(parseChannel('private-menu-x')).toBeNull();
  });

  it('lets menu staff with two-factor and the demo admin hear it', async () => {
    expect(await hears('content_editor')).toBe(true);
    expect(await hears('admin')).toBe(true);
    expect(await hears('admin', { isDemo: true, twoFactorEnabled: false })).toBe(true);
  });

  it('refuses the kitchen, support, customers, partners and staff without two-factor', async () => {
    expect(await hears('kitchen')).toBe(false);
    expect(await hears('support')).toBe(false);
    expect(await hears('customer')).toBe(false);
    expect(await hears('partner')).toBe(false);
    expect(await hears('content_editor', { twoFactorEnabled: false })).toBe(false);
  });
});
