import { describe, expect, it } from 'vitest';
import {
  historyGroups,
  historyLabel,
  noticesSummary,
  reportLine,
  reportsSummary,
  replyLine,
  statusChip,
  supportNoticesLine,
} from './report-text';

describe("the courier's report words (design 2.6 to 2.8)", () => {
  it('lists history kinds without urgent ones, cash only on cash orders', () => {
    const kinds = historyGroups(false).flatMap((group) => group.kinds);
    expect(kinds).not.toContain('accident');
    expect(kinds).not.toContain('cash-not-paid');
    expect(historyGroups(true).flatMap((group) => group.kinds)).toContain('cash-not-paid');
    expect(historyLabel('food-not-ready')).toBe('Waited too long for the food');
  });

  it('names the in-review chip with the full sentence', () => {
    expect(statusChip('in-review')).toEqual({
      label: 'Being looked at',
      name: 'Foodz support is looking at it',
    });
    expect(statusChip('closed').label).toBe('Closed');
  });

  it('summarises reports and notices for the Profile rows', () => {
    expect(reportsSummary([])).toBe('No reports yet');
    expect(
      reportsSummary([
        { status: 'sent' },
        { status: 'closed' },
        { status: 'closed' },
        { status: 'closed' },
      ]),
    ).toBe('1 open · 3 closed');
    expect(noticesSummary(0)).toBe('No notices');
    expect(noticesSummary(1)).toBe('1 notice');
  });

  it('words dates in store time', () => {
    expect(reportLine('2026-11-21T02:10:00Z', 'S3007', 'America/New_York')).toBe(
      'Fri, Nov 20 · Order S3007',
    );
    expect(replyLine('2026-11-21T02:10:00Z', 'America/New_York')).toBe(
      'Foodz support · Fri, Nov 20, 9:10 pm',
    );
  });
});

describe("support's notices while he holds an order (acceptance U5)", () => {
  it('fold into one line', () => {
    expect(supportNoticesLine(1)).toBe('An update from Foodz support.');
    expect(supportNoticesLine(2)).toBe('2 updates from Foodz support.');
  });
});
