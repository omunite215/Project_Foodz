import { afterEach, describe, expect, it } from 'vitest';
import {
  markSessionEnded,
  resetSessionEndedForTests,
  setSessionStart,
  subscribeForTests,
} from './session-ended';

const noop = () => undefined;

describe('the session-ended flag (F11 Y3)', () => {
  let heard = 0;
  let stop: () => void = noop;

  const listen = () => {
    heard = 0;
    stop = subscribeForTests(() => {
      heard += 1;
    });
  };

  afterEach(() => {
    stop();
    resetSessionEndedForTests();
    setSessionStart(null);
  });

  it('ignores an event about sessions that ended before this one began', () => {
    listen();
    setSessionStart('2026-11-28T17:00:00.000Z');
    markSessionEnded('2026-11-28T16:59:00.000Z');
    expect(heard).toBe(0);
    markSessionEnded('2026-11-28T17:05:00.000Z');
    expect(heard).toBe(1);
  });

  it('ends at once when the time is unknown (a 401), and only once', () => {
    listen();
    setSessionStart('2026-11-28T17:00:00.000Z');
    markSessionEnded();
    markSessionEnded();
    expect(heard).toBe(1);
  });
});
