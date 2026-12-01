import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  callAction,
  fieldError,
  fieldErrorsFrom,
  INTERNAL_MESSAGE,
  isOffline,
  OFFLINE_MESSAGE,
  readActionResult,
  TIMEOUT_MESSAGE,
  withoutFieldError,
} from './action-result';

describe('readActionResult', () => {
  it('passes data through', () => {
    expect(readActionResult({ data: { redirectTo: '/menu' } })).toEqual({
      ok: true,
      data: { redirectTo: '/menu' },
    });
  });

  it('keeps the safe parts of a server error', () => {
    const outcome = readActionResult({
      serverError: {
        code: 'RATE_LIMITED',
        message: 'Too many attempts. Try again in 5 minutes, or reset your password.',
        retryAfterSeconds: 300,
        fieldErrors: { password: ['Use at least 10 characters.'], junk: 'not a list' },
        details: { radiusKm: 8 },
      },
    });
    expect(outcome).toEqual({
      ok: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many attempts. Try again in 5 minutes, or reset your password.',
        retryAfterSeconds: 300,
        fieldErrors: { password: ['Use at least 10 characters.'] },
        details: { radiusKm: 8 },
      },
    });
  });

  it('turns validation errors into field errors', () => {
    const outcome = readActionResult({
      validationErrors: { _errors: ['form'], email: { _errors: ['Enter an email address.'] } },
    });
    expect(outcome).toEqual({
      ok: false,
      error: {
        code: 'INVALID_INPUT',
        message: 'Check the highlighted fields.',
        fieldErrors: { email: ['Enter an email address.'] },
      },
    });
    expect(fieldError(outcome.ok ? null : outcome.error, 'email')).toBe('Enter an email address.');
  });

  it('treats a missing or malformed answer as an internal error', () => {
    expect(readActionResult(undefined)).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: INTERNAL_MESSAGE },
    });
    expect(readActionResult({ serverError: 'boom' })).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: INTERNAL_MESSAGE },
    });
  });
});

describe('fieldErrorsFrom', () => {
  it('ignores anything that is not the formatted shape', () => {
    expect(fieldErrorsFrom(null)).toEqual({});
    expect(fieldErrorsFrom({ name: 'x', phone: { _errors: [1, 'Bad number'] } })).toEqual({
      phone: ['Bad number'],
    });
  });
});

/** An action that answers `{ data }` after `ms`, as Next's queue would hand it back. */
const answerAfter = (ms: number, data: number) => () =>
  new Promise<{ data: number }>((resolve) => setTimeout(() => resolve({ data }), ms));

describe('callAction', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('answers offline without calling when the browser is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const run = vi.fn<() => Promise<{ data: number }>>();
    expect(await callAction(run)).toEqual({
      ok: false,
      error: { code: 'OFFLINE', message: OFFLINE_MESSAGE },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('answers offline when the request fails on the network', async () => {
    const outcome = await callAction(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(outcome).toEqual({ ok: false, error: { code: 'OFFLINE', message: OFFLINE_MESSAGE } });
  });

  it('gives up after the time-out', async () => {
    vi.useFakeTimers();
    const pending = callAction(() => new Promise<never>(() => {}), { timeoutMs: 15_000 });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await pending).toEqual({
      ok: false,
      error: { code: 'TIMEOUT', message: TIMEOUT_MESSAGE },
    });
  });

  it('returns the data of a quick answer', async () => {
    expect(await callAction(async () => ({ data: 1 }))).toEqual({ ok: true, data: 1 });
  });

  it("counts an action's time from when the ones called before it have answered", async () => {
    vi.useFakeTimers();
    // Next sends a page's actions one at a time: a slow total, then a quick check behind it.
    const total = callAction(answerAfter(12_000, 1), { timeoutMs: 15_000 });
    const check = callAction(answerAfter(16_000, 2), { timeoutMs: 15_000 });
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await total).toEqual({ ok: true, data: 1 });
    // 16 s after it was called, but only 4 s of its own: not too long.
    expect(await check).toEqual({ ok: true, data: 2 });
  });

  it('still gives up on an action that is slow on its own, once the line ahead has cleared', async () => {
    vi.useFakeTimers();
    const total = callAction(answerAfter(2_000, 1), { timeoutMs: 15_000 });
    let checkOutcome: unknown;
    const check = callAction(() => new Promise<never>(() => {}), { timeoutMs: 15_000 }).then(
      (outcome) => (checkOutcome = outcome),
    );
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await total).toEqual({ ok: true, data: 1 });
    expect(checkOutcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    await check;
    expect(checkOutcome).toEqual({
      ok: false,
      error: { code: 'TIMEOUT', message: TIMEOUT_MESSAGE },
    });
  });

  it('lets the line move on when an action ahead is given up on', async () => {
    vi.useFakeTimers();
    const stuck = callAction(() => new Promise<never>(() => {}), { timeoutMs: 15_000 });
    const next = callAction(() => new Promise<never>(() => {}), { timeoutMs: 15_000 });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await stuck).toMatchObject({ ok: false, error: { code: 'TIMEOUT' } });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await next).toMatchObject({ ok: false, error: { code: 'TIMEOUT' } });
  });
});

describe('isOffline', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('trusts only a real onLine flag', () => {
    vi.stubGlobal('navigator', {});
    expect(isOffline()).toBe(false);
    vi.stubGlobal('navigator', { onLine: true });
    expect(isOffline()).toBe(false);
    vi.stubGlobal('navigator', { onLine: false });
    expect(isOffline()).toBe(true);
  });
});

describe('withoutFieldError', () => {
  const breached = {
    code: 'INVALID_INPUT',
    message: 'Check the highlighted fields.',
    fieldErrors: {
      password: ['This password has appeared in a data breach. Please choose a different one.'],
    },
  };

  it('drops the error of a field once it changes, and the failure with its last error', () => {
    expect(withoutFieldError(breached, 'password')).toBeNull();
  });

  it('keeps the errors of the other fields', () => {
    const two = {
      ...breached,
      fieldErrors: { ...breached.fieldErrors, name: ['Enter your name.'] },
    };
    expect(withoutFieldError(two, 'password')).toEqual({
      ...breached,
      fieldErrors: { name: ['Enter your name.'] },
    });
  });

  it('keeps a form-level failure, without the field error it carried', () => {
    const limited = { code: 'RATE_LIMITED', message: 'Too many attempts.', fieldErrors: {} };
    expect(withoutFieldError({ ...limited, fieldErrors: { code: ['x'] } }, 'code')).toEqual(
      limited,
    );
  });

  it('changes nothing when the field had no error', () => {
    expect(withoutFieldError(breached, 'email')).toBe(breached);
    expect(withoutFieldError(null, 'email')).toBeNull();
    const plain = { code: 'OFFLINE', message: OFFLINE_MESSAGE };
    expect(withoutFieldError(plain, 'email')).toBe(plain);
  });
});
