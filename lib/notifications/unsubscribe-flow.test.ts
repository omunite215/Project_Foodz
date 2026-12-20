import { describe, expect, it } from 'vitest';
import { pressedReadsDone, unsubscribeQuery } from './unsubscribe-flow';

describe('the unsubscribe press (security review L1)', () => {
  it('says done only when the server answered done', () => {
    expect(unsubscribeQuery({ data: { state: 'done' } })).toBe('done=1');
    expect(unsubscribeQuery({ serverError: { code: 'RATE_LIMITED' } })).toBe('limited=1');
    expect(unsubscribeQuery({ serverError: { code: 'INTERNAL' } })).toBe('error=1');
    expect(unsubscribeQuery({ serverError: { code: 'UNAVAILABLE' } })).toBe('error=1');
    expect(unsubscribeQuery(undefined)).toBe('error=1');
    expect(unsubscribeQuery({})).toBe('error=1');
  });

  it('sends a test or bad token back to the page, which reads it again', () => {
    expect(unsubscribeQuery({ data: { state: 'test' } })).toBeNull();
    expect(unsubscribeQuery({ data: { state: 'bad' } })).toBeNull();
  });

  it("never trusts the address's done for a real account, only for the demo's press", () => {
    expect(pressedReadsDone({ demo: false }, true)).toBe(false);
    expect(pressedReadsDone({ demo: true }, true)).toBe(true);
    expect(pressedReadsDone({ demo: true }, false)).toBe(false);
  });
});
