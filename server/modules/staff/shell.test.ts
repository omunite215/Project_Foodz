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
  it('sends a content editor to campaigns, with the menu before them, and no coupons', () => {
    expect(staffShellOf(facts('content_editor'), null, now)).toMatchObject({
      kind: 'staff',
      screens: ['menu', 'campaigns', 'blog', 'content'],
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

describe('the staff shell with the menu (F12.5 §11)', () => {
  it('lists the menu before campaigns for admins and the demo admin, never for support or the kitchen', () => {
    for (const shell of [
      staffShellOf(facts('admin'), null, now),
      staffShellOf(facts('admin', true), null, now),
    ]) {
      const screens = shell.kind === 'staff' ? shell.screens : [];
      expect(screens.indexOf('menu')).toBeGreaterThan(-1);
      expect(screens.indexOf('menu')).toBe(screens.indexOf('campaigns') - 1);
    }
    for (const role of ['support', 'kitchen']) {
      const shell = staffShellOf(facts(role), null, now);
      expect(shell.kind === 'staff' && shell.screens).not.toContain('menu');
    }
  });
});

describe('the staff shell with the blog (F13)', () => {
  it('gives the blog to content editors, admins and the demo admin, never to support or the kitchen', () => {
    for (const shell of [
      staffShellOf(facts('content_editor'), null, now),
      staffShellOf(facts('admin'), null, now),
      staffShellOf(facts('admin', true), null, now),
    ]) {
      expect(shell.kind === 'staff' && shell.screens).toContain('blog');
    }
    for (const role of ['support', 'kitchen']) {
      const shell = staffShellOf(facts(role), null, now);
      expect(shell.kind === 'staff' && shell.screens).not.toContain('blog');
    }
  });
});
