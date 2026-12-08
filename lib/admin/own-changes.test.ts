import { beforeEach, describe, expect, it } from 'vitest';
import {
  ECHO_MS,
  isOwnEcho,
  ownChangeAnswered,
  ownChangeSent,
  resetOwnChanges,
} from './own-changes';

const event = (id: string, kind: string, at: string) => ({ id, kind, at });

describe('own changes (staff acceptance M1)', () => {
  beforeEach(() => resetOwnChanges());

  it('takes the event that comes while her change is on its way as its echo', () => {
    ownChangeSent('kbbq', 1_000);
    expect(isOwnEcho(event('kbbq', 'paused', 'a'), 1_200)).toBe(true);
    ownChangeAnswered('kbbq', true, 1_500);
    // Someone else's change after hers reads at once.
    expect(isOwnEcho(event('kbbq', 'resumed', 'b'), 2_000)).toBe(false);
  });

  it('takes one event after the answer, within 10 s, and none after that', () => {
    ownChangeSent('kbbq', 1_000);
    ownChangeAnswered('kbbq', true, 1_500);
    expect(isOwnEcho(event('kbbq', 'paused', 'a'), 1_500 + ECHO_MS)).toBe(true);
    ownChangeSent('noodle', 1_000);
    ownChangeAnswered('noodle', true, 1_500);
    expect(isOwnEcho(event('noodle', 'paused', 'a'), 1_501 + ECHO_MS)).toBe(false);
  });

  it('expects no echo for a refused change', () => {
    ownChangeSent('kbbq', 1_000);
    ownChangeAnswered('kbbq', false, 1_500);
    expect(isOwnEcho(event('kbbq', 'paused', 'a'), 1_600)).toBe(false);
  });

  it('counts one echo per change: a pause and its Undo give two', () => {
    ownChangeSent('kbbq', 1_000);
    ownChangeAnswered('kbbq', true, 1_100);
    ownChangeSent('kbbq', 1_200);
    expect(isOwnEcho(event('kbbq', 'paused', 'a'), 1_300)).toBe(true);
    expect(isOwnEcho(event('kbbq', 'resumed', 'b'), 1_400)).toBe(true);
    ownChangeAnswered('kbbq', true, 1_500);
    expect(isOwnEcho(event('kbbq', 'paused', 'c'), 1_600)).toBe(false);
  });

  it('decides once per event, for every screen that hears it', () => {
    ownChangeSent('kbbq', 1_000);
    const echo = event('kbbq', 'paused', 'a');
    expect(isOwnEcho(echo, 1_100)).toBe(true);
    expect(isOwnEcho(echo, 1_100)).toBe(true);
    const other = event('kbbq', 'resumed', 'b');
    expect(isOwnEcho(other, 1_200)).toBe(false);
    expect(isOwnEcho(other, 1_200)).toBe(false);
  });

  it('never takes another campaign’s event', () => {
    ownChangeSent('kbbq', 1_000);
    expect(isOwnEcho(event('noodle', 'paused', 'a'), 1_100)).toBe(false);
    expect(isOwnEcho(event('kbbq', 'paused', 'a'), 1_100)).toBe(true);
  });
});
