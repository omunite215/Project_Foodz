import { describe, expect, it } from 'vitest';
import { caseEventWords } from '@/server/modules/support/text';
import { caseHistoryRows, caseStatusChipText } from './case-history';

const event = (type: string, data: unknown, byName: string | null = null) => ({
  at: '2026-11-28T21:40:00.000Z',
  type,
  byName,
  words: caseEventWords(type, data),
});

describe("F11's lines on the case page (acceptance F1)", () => {
  it('reads "Upheld · banned" in the header once the report\'s ban is recorded (A92.1)', () => {
    const history = [
      event('filed', {}),
      event('upheld', {}, 'Morgan Diaz'),
      event('banned', { banId: 'b' }, 'Morgan Diaz'),
    ];
    expect(caseStatusChipText('UPHELD', history)).toBe('Upheld · banned');
  });

  it("keeps F10's words otherwise", () => {
    expect(caseStatusChipText('UPHELD', [event('upheld', {})])).toBe('Upheld');
    expect(caseStatusChipText('SENT', [event('banned', {})])).toBe('Sent');
  });

  it('lists the release when the holder lost staff access (A95.1), and the ban with who did it', () => {
    const rows = caseHistoryRows([
      event('filed', {}),
      event('released', { reason: 'staff-access-ended', staffName: 'Noor Rahman' }),
      event('banned', { banId: 'b' }, 'Morgan Diaz'),
    ]);
    expect(rows.map(({ kind, sentence, details }) => ({ kind, sentence, details }))).toEqual([
      {
        kind: 'released',
        sentence: 'Released: Noor Rahman can no longer use staff tools',
        details: null,
      },
      { kind: 'banned', sentence: 'Upheld · banned', details: 'By Morgan Diaz' },
    ]);
  });

  it("leaves F10's own events and an ordinary release off", () => {
    expect(
      caseHistoryRows([event('filed', {}), event('released', { reason: 'by-hand' }, 'Morgan')]),
    ).toEqual([]);
  });
});
