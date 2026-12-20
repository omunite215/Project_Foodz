import { describe, expect, it } from 'vitest';
import { createUndoDeadlines, undoLeft, undoShown } from './undo-state';

const UNTIL = '2026-12-02T13:00:10.000Z';

describe('createUndoDeadlines', () => {
  it('fixes each deadline the first time it is read, whatever the offset says later', () => {
    let offset = 100;
    const deadlines = createUndoDeadlines((iso) => Date.parse(iso) - offset);
    const first = deadlines.localMs(UNTIL);
    expect(first).toBe(Date.parse(UNTIL) - 100);
    // A later answer that arrived slowly moves the offset: the strip and the notice still agree.
    offset = -600;
    expect(deadlines.localMs(UNTIL)).toBe(first);
    expect(deadlines.localMs('2026-12-02T13:05:00.000Z')).toBe(
      Date.parse('2026-12-02T13:05:00.000Z') + 600,
    );
  });

  it('reads open until the fixed deadline only', () => {
    const deadlines = createUndoDeadlines((iso) => Date.parse(iso));
    const at = Date.parse(UNTIL);
    expect(deadlines.open(UNTIL, at - 1)).toBe(true);
    expect(deadlines.open(UNTIL, at)).toBe(false);
    expect(deadlines.open(null, at - 1)).toBe(false);
  });

  it('counts an answered Undo from when its action was sent, on the database clock alone', () => {
    // The page's offset (this server's clock) says 700 ms ahead; the database's pair decides.
    const deadlines = createUndoDeadlines((iso) => Date.parse(iso) - 700);
    const sentAt = 1_000_000;
    const at = deadlines.fromAnswer({ until: UNTIL, at: '2026-12-02T13:00:00.000Z' }, sentAt);
    expect(at).toBe(sentAt + 10_000);
    // The strip, the row's Undo and the notice read that same deadline.
    expect(deadlines.localMs(UNTIL)).toBe(sentAt + 10_000);
    expect(deadlines.open(UNTIL, sentAt + 9_999)).toBe(true);
    expect(deadlines.open(UNTIL, sentAt + 10_000)).toBe(false);
  });

  it('counts a replayed answer from its time left, and keeps a deadline already fixed', () => {
    const deadlines = createUndoDeadlines((iso) => Date.parse(iso));
    // A replay a few seconds on: 3 s were left when the database answered.
    expect(deadlines.fromAnswer({ until: UNTIL, at: '2026-12-02T13:00:07.000Z' }, 50)).toBe(3_050);
    expect(deadlines.fromAnswer({ until: UNTIL, at: '2026-12-02T13:00:00.000Z' }, 90)).toBe(3_050);
  });

  it('reads the page clock for an answer without the database instant', () => {
    const deadlines = createUndoDeadlines((iso) => Date.parse(iso) - 100);
    expect(deadlines.fromAnswer({ until: UNTIL }, 0)).toBe(Date.parse(UNTIL) - 100);
  });

  it('keeps no more than its last 100 deadlines', () => {
    const deadlines = createUndoDeadlines((iso) => Date.parse(iso));
    for (let i = 0; i < 150; i++) deadlines.localMs(new Date(Date.parse(UNTIL) + i).toISOString());
    expect(deadlines.size()).toBe(100);
  });
});

describe('undoShown', () => {
  const undo = { eventId: 'e1', until: UNTIL };

  it('shows an Undo while its time is open', () => {
    expect(undoShown({ undo, open: true, pressed: false, done: null })).toBe(true);
    expect(undoShown({ undo, open: false, pressed: false, done: null })).toBe(false);
    expect(undoShown({ undo: null, open: true, pressed: false, done: null })).toBe(false);
  });

  it('keeps a pressed Undo past its deadline until the answer (design 3.1)', () => {
    expect(undoShown({ undo, open: false, pressed: true, done: null })).toBe(true);
  });

  it('takes it away once answered, either way', () => {
    expect(
      undoShown({ undo, open: true, pressed: false, done: { eventId: 'e1', refused: true } }),
    ).toBe(false);
    expect(
      undoShown({ undo, open: true, pressed: false, done: { eventId: 'e1', refused: false } }),
    ).toBe(false);
    // A later Undo (another pause) is a new one.
    expect(
      undoShown({
        undo: { eventId: 'e2', until: UNTIL },
        open: true,
        pressed: false,
        done: { eventId: 'e1', refused: true },
      }),
    ).toBe(true);
  });
});

describe('undoLeft', () => {
  const undo = { eventId: 'e1', until: UNTIL };

  it('times out only an Undo nobody pressed', () => {
    expect(undoLeft({ undo, open: false, done: null })).toBe('timed-out');
  });

  it('gives the refused one its place, without saying the time is over', () => {
    expect(undoLeft({ undo, open: false, done: { eventId: 'e1', refused: true } })).toBe('refused');
    expect(undoLeft({ undo, open: true, done: { eventId: 'e1', refused: true } })).toBe('refused');
  });

  it('leaves focus to the screen after an Undo that went through, even past the deadline', () => {
    expect(undoLeft({ undo, open: false, done: { eventId: 'e1', refused: false } })).toBe('undone');
    expect(undoLeft({ undo: null, open: false, done: null })).toBe('undone');
  });

  it('says nothing when it went for another reason while still open', () => {
    expect(undoLeft({ undo, open: true, done: null })).toBe('undone');
  });
});
