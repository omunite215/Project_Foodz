import { describe, expect, it } from 'vitest';
import {
  addStoreDays,
  clockChangesBetween,
  closingTimeOn,
  hoursBetween,
  resolveStoreTime,
  toStoreWall,
} from './store-time';

const ZONE = 'America/New_York';
const pad = (n: number) => String(n).padStart(2, '0');

describe('resolveStoreTime', () => {
  it('turns an ordinary wall time into its instant', () => {
    const result = resolveStoreTime('2026-12-04', '18:00', ZONE);
    expect(result).toEqual({
      ok: true,
      at: new Date('2026-12-04T23:00:00.000Z'),
      abbr: 'EST',
      repeated: false,
    });
  });

  it('refuses every minute of the hour skipped on Sun, Mar 14, 2027', () => {
    for (let minute = 0; minute < 60; minute++) {
      const result = resolveStoreTime('2027-03-14', `02:${pad(minute)}`, ZONE);
      expect(result).toEqual({
        ok: false,
        code: 'TIME_DOES_NOT_EXIST',
        gapFrom: '02:00',
        gapTo: '03:00',
        firstValid: '03:00',
      });
    }
    expect(resolveStoreTime('2027-03-14', '01:59', ZONE)).toMatchObject({ ok: true, abbr: 'EST' });
    expect(resolveStoreTime('2027-03-14', '03:00', ZONE)).toMatchObject({
      ok: true,
      at: new Date('2027-03-14T07:00:00.000Z'),
      abbr: 'EDT',
    });
  });

  it('asks which of the two 1:xx am on Sun, Nov 7, 2027, an hour apart', () => {
    for (let minute = 0; minute < 60; minute++) {
      const result = resolveStoreTime('2027-11-07', `01:${pad(minute)}`, ZONE);
      if (result.ok || result.code !== 'TIME_AMBIGUOUS') throw new Error('expected ambiguous');
      expect(result.first.abbr).toBe('EDT');
      expect(result.second.abbr).toBe('EST');
      expect(result.second.at.getTime() - result.first.at.getTime()).toBe(3_600_000);
    }
    expect(resolveStoreTime('2027-11-07', '01:30', ZONE, 'first')).toEqual({
      ok: true,
      at: new Date('2027-11-07T05:30:00.000Z'),
      abbr: 'EDT',
      repeated: true,
    });
    expect(resolveStoreTime('2027-11-07', '01:30', ZONE, 'second')).toEqual({
      ok: true,
      at: new Date('2027-11-07T06:30:00.000Z'),
      abbr: 'EST',
      repeated: true,
    });
    expect(resolveStoreTime('2027-11-07', '02:00', ZONE)).toMatchObject({
      ok: true,
      repeated: false,
    });
  });
});

describe('toStoreWall', () => {
  it('reads an instant back as the store’s date, time and abbreviation', () => {
    expect(toStoreWall(new Date('2026-12-04T23:00:00.000Z'), ZONE)).toEqual({
      date: '2026-12-04',
      time: '18:00',
      fold: null,
      abbr: 'EST',
    });
  });

  it('names which 1:30 am an instant in the repeated hour is', () => {
    expect(toStoreWall(new Date('2027-11-07T05:30:00.000Z'), ZONE)).toMatchObject({
      time: '01:30',
      fold: 'first',
      abbr: 'EDT',
    });
    expect(toStoreWall(new Date('2027-11-07T06:30:00.000Z'), ZONE)).toMatchObject({
      time: '01:30',
      fold: 'second',
      abbr: 'EST',
    });
  });
});

describe('addStoreDays', () => {
  it('keeps the wall clock across the spring change', () => {
    const start = resolveStoreTime('2027-03-12', '18:00', ZONE);
    const end = addStoreDays('2027-03-12', '18:00', 7, ZONE);
    if (!start.ok || !end.ok) throw new Error('expected times');
    expect(toStoreWall(end.at, ZONE)).toMatchObject({ date: '2027-03-19', time: '18:00' });
    expect(hoursBetween(start.at, end.at)).toBe(167);
  });

  it('answers the gap when a preset lands in it', () => {
    expect(addStoreDays('2027-03-07', '02:30', 7, ZONE)).toMatchObject({
      ok: false,
      code: 'TIME_DOES_NOT_EXIST',
    });
  });

  it('keeps the wall clock across the autumn change', () => {
    const start = resolveStoreTime('2027-11-05', '18:00', ZONE);
    const end = addStoreDays('2027-11-05', '18:00', 7, ZONE);
    if (!start.ok || !end.ok) throw new Error('expected times');
    expect(hoursBetween(start.at, end.at)).toBe(169);
  });
});

describe('hoursBetween and clockChangesBetween', () => {
  it('counts 23 hours across the spring change and 25 across the autumn one', () => {
    const spring = [
      resolveStoreTime('2027-03-13', '21:00', ZONE),
      resolveStoreTime('2027-03-14', '21:00', ZONE),
    ];
    const autumn = [
      resolveStoreTime('2027-11-06', '21:00', ZONE),
      resolveStoreTime('2027-11-07', '21:00', ZONE),
    ];
    const [a, b] = spring;
    const [c, d] = autumn;
    if (!a?.ok || !b?.ok || !c?.ok || !d?.ok) throw new Error('expected times');
    expect(hoursBetween(a.at, b.at)).toBe(23);
    expect(hoursBetween(c.at, d.at)).toBe(25);
    expect(clockChangesBetween(a.at, b.at, ZONE)).toEqual([
      { at: new Date('2027-03-14T07:00:00.000Z'), direction: 'forward', date: '2027-03-14' },
    ]);
    expect(clockChangesBetween(c.at, d.at, ZONE)).toEqual([
      { at: new Date('2027-11-07T06:00:00.000Z'), direction: 'back', date: '2027-11-07' },
    ]);
  });

  it('finds every change in a year-long window and none in a quiet week', () => {
    const year = clockChangesBetween(
      new Date('2027-01-01T00:00:00Z'),
      new Date('2027-12-31T00:00:00Z'),
      ZONE,
    );
    expect(year.map((change) => change.direction)).toEqual(['forward', 'back']);
    expect(
      clockChangesBetween(new Date('2026-12-01T00:00:00Z'), new Date('2026-12-08T00:00:00Z'), ZONE),
    ).toEqual([]);
  });
});

describe('closingTimeOn', () => {
  const hours = {
    fri: { open: '11:00', close: '23:00' },
    sat: { open: '18:00', close: '02:00' },
  };

  it('reads the closing hour of that weekday', () => {
    expect(closingTimeOn('2026-12-04', hours, ZONE)).toEqual({ date: '2026-12-04', time: '23:00' });
  });

  it('puts a close after midnight on the next day', () => {
    expect(closingTimeOn('2026-12-05', hours, ZONE)).toEqual({ date: '2026-12-06', time: '02:00' });
  });

  it('answers null on a closed day', () => {
    expect(closingTimeOn('2026-12-07', hours, ZONE)).toBeNull();
  });
});
