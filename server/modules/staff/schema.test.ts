import { describe, expect, it } from 'vitest';
import { STEP_UP_ERRORS, STEP_UP_WINDOW_MS, stepUpInput, stepUpWindowMs } from './schema';

const messagesOf = (result: { error?: { issues: { message: string }[] } }) =>
  result.error?.issues.map((issue) => issue.message) ?? [];

describe('stepUpInput (A7.10)', () => {
  it('accepts six digits, with spaces or a dash', () => {
    expect(stepUpInput.parse({ method: 'totp', code: '123 456' })).toEqual({
      method: 'totp',
      code: '123456',
    });
    expect(stepUpInput.parse({ method: 'totp', code: '123-456' }).code).toBe('123456');
  });

  it('accepts a backup code', () => {
    expect(stepUpInput.parse({ method: 'backup', code: ' AbCdE-12345 ' })).toEqual({
      method: 'backup',
      code: 'AbCdE-12345',
    });
  });

  it.each([
    [{ method: 'totp', code: '12345' }, STEP_UP_ERRORS.totpFormat],
    [{ method: 'totp', code: '1234567' }, STEP_UP_ERRORS.totpFormat],
    [{ method: 'totp', code: 'abcdef' }, STEP_UP_ERRORS.totpFormat],
    [{ method: 'backup', code: 'no' }, STEP_UP_ERRORS.backupFormat],
    [{ method: 'backup', code: 'has space!' }, STEP_UP_ERRORS.backupFormat],
  ])('refuses %j', (input, message) => {
    expect(messagesOf(stepUpInput.safeParse(input))).toEqual([message]);
  });

  it('refuses other methods, long codes and unknown fields', () => {
    expect(stepUpInput.safeParse({ method: 'sms', code: '123456' }).success).toBe(false);
    expect(stepUpInput.safeParse({ method: 'backup', code: 'x'.repeat(65) }).success).toBe(false);
    expect(stepUpInput.safeParse({ method: 'totp', code: '123456', orderId: 'x' }).success).toBe(
      false,
    );
  });
});

describe('the step-up window knob (F11 §22)', () => {
  it('only shortens, only under the test flag, never on production', () => {
    expect(stepUpWindowMs({})).toBe(STEP_UP_WINDOW_MS);
    expect(stepUpWindowMs({ STEP_UP_MINUTES: '1' })).toBe(STEP_UP_WINDOW_MS);
    expect(stepUpWindowMs({ FOODZ_TEST_TIMING: '1', STEP_UP_MINUTES: '1' })).toBe(60_000);
    expect(stepUpWindowMs({ FOODZ_TEST_TIMING: '1', STEP_UP_MINUTES: '30' })).toBe(
      STEP_UP_WINDOW_MS,
    );
    expect(
      stepUpWindowMs({
        FOODZ_TEST_TIMING: '1',
        STEP_UP_MINUTES: '1',
        FOODZ_DEPLOYMENT: 'production',
      }),
    ).toBe(STEP_UP_WINDOW_MS);
  });
});
