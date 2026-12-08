import { describe, expect, it } from 'vitest';
import { refreshIn } from './refresh-at';

const NOW = '2026-12-07T03:26:27.000Z';

describe('reading again at the next start or end a screen knows (staff acceptance S10)', () => {
  it('waits for the usual refresh when nothing starts or ends sooner', () => {
    expect(refreshIn([null, undefined, '2026-12-07T05:00:00.000Z'], NOW, 0, 60_000)).toBe(60_000);
  });

  it('reads just after a start that comes before the usual refresh', () => {
    expect(refreshIn(['2026-12-07T03:26:44.000Z'], NOW, 0, 60_000)).toBe(17_000 + 750);
  });

  it('takes the soonest of several, and counts the time since the read', () => {
    const at = ['2026-12-07T03:27:20.000Z', '2026-12-07T03:26:50.000Z'];
    expect(refreshIn(at, NOW, 3_000, 60_000)).toBe(20_000 + 750);
  });

  it('skips instants already passed, which the last read showed', () => {
    expect(refreshIn(['2026-12-07T03:26:00.000Z'], NOW, 0, 60_000)).toBe(60_000);
  });

  it('never reads again sooner than a second', () => {
    expect(refreshIn(['2026-12-07T03:26:27.100Z'], NOW, 0, 60_000)).toBe(1_000);
  });

  it('ignores an answer without a usable clock', () => {
    expect(refreshIn(['2026-12-07T03:26:44.000Z'], 'not a time', 0, 60_000)).toBe(60_000);
  });
});
