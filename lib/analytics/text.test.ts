import { describe, expect, it } from 'vitest';
import { changeWords, durationText, figureText, longRange, pointLabel, shortRange } from './text';

describe('figureText', () => {
  it('writes each kind in its unit, and a dash for no figure', () => {
    expect(figureText(464450, 'money')).toBe('$4,644.50');
    expect(figureText(120, 'count')).toBe('120');
    expect(figureText(0.048, 'share')).toBe('4.8%');
    expect(figureText(0.87, 'share')).toBe('87%');
    expect(figureText(41, 'minutes')).toBe('41 min');
    expect(figureText(2.345, 'rate')).toBe('2.3');
    expect(figureText(null, 'money')).toBe('–');
    expect(durationText(513_000)).toBe('142 h 30 min');
    expect(durationText(2700)).toBe('45 min');
  });
});

describe('changeWords (A217.2-A217.4)', () => {
  it('changes money and counts by a percentage, whole from 10%', () => {
    expect(changeWords(464450, 399520, 'money', 'ok')).toBe('up 16% (was $3,995.20)');
    expect(changeWords(120, 104, 'count', 'ok')).toBe('up 15% (was 104)');
    expect(changeWords(3870, 3842, 'money', 'ok')).toBe('up 0.7% (was $38.42)');
    expect(changeWords(3, 8, 'count', 'ok')).toBe('down 63% (was 8)');
  });

  it('changes shares by points and minutes by minutes', () => {
    expect(changeWords(0.048, 0.028, 'share', 'ok')).toBe('up 2.0 points (was 2.8%)');
    expect(changeWords(0.87, 0.888, 'share', 'ok')).toBe('down 1.8 points (was 89%)');
    expect(changeWords(41, 39, 'minutes', 'ok')).toBe('2 min slower (was 39 min)');
    expect(changeWords(37, 39, 'minutes', 'ok')).toBe('2 min faster (was 39 min)');
  });

  it('says no change, up from zero, no orders, and nothing when off', () => {
    expect(changeWords(5, 5, 'count', 'ok')).toBe('no change (was 5)');
    expect(changeWords(500, 0, 'money', 'ok')).toBe('up from $0.00');
    expect(changeWords(103185, null, 'money', 'no-orders', 'Fri, Jan 1')).toBe(
      'no orders in Fri, Jan 1 to compare with',
    );
    expect(changeWords(5, 4, 'count', 'off')).toBeNull();
    expect(changeWords(5, 4, 'count', 'before-figures')).toBeNull();
    expect(changeWords(null, 4, 'money', 'ok')).toBeNull();
  });
});

describe('ranges', () => {
  it('reads ranges and points', () => {
    expect(longRange('2027-01-04', '2027-01-10')).toBe('Mon, Jan 4 – Sun, Jan 10, 2027');
    expect(longRange('2026-12-28', '2027-01-03')).toBe('Mon, Dec 28, 2026 – Sun, Jan 3, 2027');
    expect(shortRange('2027-01-04', '2027-01-10')).toBe('Jan 4 – 10');
    expect(pointLabel({ from: '2026-12-28', to: '2026-12-30', days: 3 })).toBe(
      'Mon, Dec 28 – Wed, Dec 30 · 3 days',
    );
    expect(pointLabel({ from: '2027-01-04', to: '2027-01-04', days: 1 })).toBe('Mon, Jan 4');
  });
});
