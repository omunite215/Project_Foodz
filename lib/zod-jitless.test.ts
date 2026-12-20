import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { skipZodEvalCheck } from './zod-jitless';

describe('skipZodEvalCheck', () => {
  it("turns off the eval check Zod makes on its first parse, so the CSP doesn't report it", () => {
    skipZodEvalCheck();
    expect(z.config().jitless).toBe(true);
    expect(z.object({ name: z.string() }).parse({ name: 'Dana' })).toEqual({ name: 'Dana' });
  });
});
