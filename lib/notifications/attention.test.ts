import { describe, expect, it } from 'vitest';
import { type AttentionFact, MAX_LINES, shapeAttention, SOURCES_FOR } from './attention';

const now = new Date('2026-12-19T19:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

describe('Needs attention (F17 §9.1)', () => {
  it('puts urgent cases first, one line each, then groups the rest with the oldest named', () => {
    const facts: AttentionFact[] = [
      { kind: 'order-new', at: ago(12), name: 'Order 1043', href: '/admin/orders/b' },
      { kind: 'order-new', at: ago(25), name: 'Order 1042', href: '/admin/orders/a' },
      { kind: 'case-urgent', at: ago(3), name: 'Case 7', detail: 'Missing items', href: '/c7' },
      { kind: 'case-urgent', at: ago(9), name: 'Case 5', href: '/c5' },
      { kind: 'partner-applications', at: ago(0), name: 'x', href: '/admin/partners', count: 3 },
      { kind: 'case-overdue', at: ago(40), name: 'Case 2', href: '/c2' },
    ];
    const { lines, more } = shapeAttention(facts, now);
    expect(more).toBe(0);
    expect(lines.map((line) => [line.kind, line.count, line.words])).toEqual([
      ['case-urgent', 1, 'Urgent: Case 5'],
      ['case-urgent', 1, 'Urgent: Missing items'],
      ['order-new', 2, '2 orders waiting in New, the oldest Order 1042 for 25 min'],
      ['case-overdue', 1, 'Case 2 is past its due time'],
      ['partner-applications', 3, '3 partner applications to review'],
    ]);
    expect(lines[2]?.href).toBe('/admin/orders/a');
  });

  it('caps the card at 20 lines and counts the rest', () => {
    const facts: AttentionFact[] = Array.from({ length: 23 }, (_, index) => ({
      kind: 'case-urgent' as const,
      at: ago(index),
      name: `Case ${index}`,
      href: `/c${index}`,
    }));
    const { lines, more } = shapeAttention(facts, now);
    expect(lines).toHaveLength(MAX_LINES);
    expect(more).toBe(3);
  });

  it('says nothing for an empty list and words single lines plainly', () => {
    expect(shapeAttention([], now)).toEqual({ lines: [], more: 0 });
    const single = shapeAttention(
      [{ kind: 'order-new', at: ago(75), name: 'Order 9', href: '/o' }],
      now,
    );
    expect(single.lines[0]?.words).toBe('Order 9 has waited in New for 1 h 15 min');
  });

  it('asks each role only the sources it may see', () => {
    expect(SOURCES_FOR.content_editor).toEqual(['campaigns']);
    expect(SOURCES_FOR.support).not.toContain('campaigns');
    expect(SOURCES_FOR.admin).toEqual(['orders', 'cases', 'partners', 'campaigns']);
  });
});
