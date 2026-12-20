import { describe, expect, it } from 'vitest';
import { bellBadgeText, bellLabel, dayHeading, groupByDay } from './text';

const ZONE = 'America/New_York';

describe('the bell (F17 design 1.1, 1.2)', () => {
  it('says the count once, in its name, and stops at "more than 9"', () => {
    expect(bellLabel(null)).toBe('Notifications');
    expect(bellLabel(0)).toBe('Notifications');
    expect(bellLabel(3)).toBe('Notifications, 3 unread');
    expect(bellLabel(10)).toBe('Notifications, more than 9 unread');
  });

  it('draws 1 to 9, then 9+', () => {
    expect(bellBadgeText(1)).toBe('1');
    expect(bellBadgeText(9)).toBe('9');
    expect(bellBadgeText(10)).toBe('9+');
  });
});

describe('day headings in store time (design 2.2)', () => {
  const now = new Date('2026-12-19T15:00:00Z');

  it('reads today, yesterday, a weekday date, and the year only for another year', () => {
    expect(dayHeading(new Date('2026-12-19T13:00:00Z'), now, ZONE)).toBe('Today');
    expect(dayHeading(new Date('2026-12-18T13:00:00Z'), now, ZONE)).toBe('Yesterday');
    expect(dayHeading(new Date('2026-12-02T13:00:00Z'), now, ZONE)).toBe('Wed, Dec 2');
    expect(dayHeading(new Date('2025-12-29T13:00:00Z'), now, ZONE)).toBe('Mon, Dec 29, 2025');
  });

  it('puts a notice at 11:30 pm store time under that day, not the next UTC day', () => {
    expect(dayHeading(new Date('2026-12-19T04:30:00Z'), now, ZONE)).toBe('Yesterday');
  });

  it('groups rows by store day, keeping their order', () => {
    const groups = groupByDay(
      [
        { id: 'a', createdAt: '2026-12-19T14:00:00Z' },
        { id: 'b', createdAt: '2026-12-19T13:00:00Z' },
        { id: 'c', createdAt: '2026-12-18T13:00:00Z' },
      ],
      now,
      ZONE,
    );
    expect(groups.map((group) => [group.heading, group.rows.map((row) => row.id)])).toEqual([
      ['Today', ['a', 'b']],
      ['Yesterday', ['c']],
    ]);
  });
});
