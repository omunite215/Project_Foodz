import { describe, expect, it } from 'vitest';
import { MENU_UNDO_SECONDS, menuUndoSeconds } from './timings';

describe('menuUndoSeconds', () => {
  it('is the story’s 10 seconds by default', () => {
    expect(MENU_UNDO_SECONDS).toBe(10);
    expect(menuUndoSeconds({})).toBe(10);
  });

  it('ignores the knob without the test flag', () => {
    expect(menuUndoSeconds({ MENU_UNDO_SECONDS: '2' })).toBe(10);
    expect(menuUndoSeconds({ FOODZ_TEST_TIMING: '0', MENU_UNDO_SECONDS: '2' })).toBe(10);
  });

  it('shortens under the test flag', () => {
    expect(menuUndoSeconds({ FOODZ_TEST_TIMING: '1', MENU_UNDO_SECONDS: '2' })).toBe(2);
    expect(menuUndoSeconds({ FOODZ_TEST_TIMING: 'true', MENU_UNDO_SECONDS: '1' })).toBe(1);
    expect(menuUndoSeconds({ FOODZ_TEST_TIMING: '1', MENU_UNDO_SECONDS: '10' })).toBe(10);
    expect(menuUndoSeconds({ FOODZ_TEST_TIMING: '1' })).toBe(10);
  });

  it('refuses a longer window or a value that is not a number from 1 to 10', () => {
    for (const raw of ['11', '600', '0', '0.5', '-3', 'abc', '', '  ', 'Infinity']) {
      expect(menuUndoSeconds({ FOODZ_TEST_TIMING: '1', MENU_UNDO_SECONDS: raw })).toBe(10);
    }
  });

  it('refuses the knob on a production deployment', () => {
    for (const production of [
      { FOODZ_DEPLOYMENT: 'production' },
      { VERCEL_ENV: 'production' },
      { ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/task' },
    ]) {
      expect(
        menuUndoSeconds({ FOODZ_TEST_TIMING: '1', MENU_UNDO_SECONDS: '2', ...production }),
      ).toBe(10);
    }
  });
});
