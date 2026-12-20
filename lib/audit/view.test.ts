import { describe, expect, it } from 'vitest';
import { AUDIT_PATH, auditHref, DEFAULT_VIEW, isDefaultView, parseAuditView } from './view';

/*
 * F18 §1.3: the audit view's address. Anything unknown is dropped and named, never an error;
 * the address never holds a search's text.
 */

const ORDER = '0d9c8c4e-3c3a-4f0e-9a51-6f1f2f6f5a10';

describe('parseAuditView', () => {
  it('reads the defaults from a bare address', () => {
    expect(parseAuditView({})).toEqual({ view: DEFAULT_VIEW, before: null, dropped: [] });
    expect(isDefaultView(DEFAULT_VIEW)).toBe(true);
    expect(auditHref(DEFAULT_VIEW)).toBe(AUDIT_PATH);
  });

  it('round-trips a full view and its cursor', () => {
    const params = {
      category: 'refunds,store-settings',
      person: ORDER,
      side: 'about',
      from: '2026-12-01',
      to: '2026-12-19',
      search: `order.${ORDER}`,
      before: '1766158200000_48213',
    };
    const { view, before, dropped } = parseAuditView(params);
    expect(dropped).toEqual([]);
    expect(view).toEqual({
      categories: ['refunds', 'store-settings'],
      person: { kind: 'account', id: ORDER },
      side: 'about',
      dates: { from: '2026-12-01', to: '2026-12-19' },
      search: { kind: 'order', orderId: ORDER },
    });
    const href = auditHref(view, before);
    expect(parseAuditView(Object.fromEntries(new URL(href, 'http://x').searchParams))).toEqual({
      view,
      before,
      dropped: [],
    });
  });

  it('drops and names what it does not know', () => {
    const { view, dropped } = parseAuditView({
      category: 'refunds,not-a-category',
      person: 'robin@example.com',
      side: 'by',
      dates: 'forever',
      search: 'network.203.0.113.7',
      before: 'yesterday',
    });
    expect(view).toEqual({ ...DEFAULT_VIEW, categories: ['refunds'] });
    expect(dropped).toEqual(['category', 'person', 'side', 'dates', 'search', 'before']);
  });

  it('refuses dates the wrong way round, and keeps the anonymous and system people', () => {
    expect(parseAuditView({ from: '2026-12-19', to: '2026-12-01' }).dropped).toEqual(['dates']);
    expect(parseAuditView({ person: 'system' }).view.person).toEqual({ kind: 'system' });
    expect(parseAuditView({ person: 'anonymous', side: 'about' }).dropped).toEqual(['side']);
  });
});
