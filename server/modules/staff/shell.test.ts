import { describe, expect, it } from 'vitest';
import { staffShellOf } from './service';

const now = new Date('2026-12-04T22:30:00Z');
const facts = (role: string, isDemo = false) => ({
  user: { name: 'Taylor Brooks', role, isDemo, twoFactorEnabled: true, banned: false },
  session: {
    createdAt: new Date(now.getTime() - 60_000),
    expiresAt: new Date(now.getTime() + 3_600_000),
  },
});

describe('the staff shell with campaigns and coupons (F12 §15)', () => {
  it('sends a content editor to campaigns, with a sidebar, and no coupons', () => {
    expect(staffShellOf(facts('content_editor'), null, now)).toMatchObject({
      kind: 'staff',
      screens: ['campaigns'],
      home: '/admin/campaigns',
      sidebar: true,
    });
  });

  it('gives support coupons, admin both, and the kitchen neither', () => {
    const support = staffShellOf(facts('support'), null, now);
    expect(support.kind === 'staff' && support.screens).toContain('coupons');
    expect(support.kind === 'staff' && support.screens).not.toContain('campaigns');
    const admin = staffShellOf(facts('admin'), null, now);
    expect(admin.kind === 'staff' && admin.screens).toEqual(
      expect.arrayContaining(['campaigns', 'coupons']),
    );
    expect(admin).toMatchObject({ home: '/admin/orders' });
    const kitchen = staffShellOf(facts('kitchen'), null, now);
    expect(kitchen).toMatchObject({ screens: ['orderBoard'], sidebar: false });
  });
});
