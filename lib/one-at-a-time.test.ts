import { describe, expect, it } from 'vitest';
import { oneAtATime } from './one-at-a-time';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('oneAtATime', () => {
  it('skips a call while the last one is still out, so a timer never queues a second', async () => {
    const answers = [deferred<string>(), deferred<string>()];
    let calls = 0;
    const tick = oneAtATime(() => answers[calls++]!.promise);

    const first = tick();
    const skipped = tick();
    expect(calls).toBe(1);
    await expect(skipped).resolves.toBeUndefined();

    answers[0]!.resolve('placed');
    await expect(first).resolves.toBe('placed');

    const next = tick();
    expect(calls).toBe(2);
    answers[1]!.resolve('again');
    await expect(next).resolves.toBe('again');
  });

  it('runs again after a call that failed', async () => {
    let calls = 0;
    const tick = oneAtATime(async () => {
      calls += 1;
      if (calls === 1) throw new Error('lost');
      return 'ok';
    });

    await expect(tick()).rejects.toThrow('lost');
    await expect(tick()).resolves.toBe('ok');
    expect(calls).toBe(2);
  });
});
