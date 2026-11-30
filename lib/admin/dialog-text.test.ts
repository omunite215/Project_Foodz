import { describe, expect, it } from 'vitest';
import {
  choiceCents,
  customerSeesWords,
  overCapWords,
  withCapLine,
  decideActionLabel,
  halfCentsOf,
  limitWords,
  parseAmount,
  previewTotal,
  textProblem,
} from './dialog-text';

const line = { figureCents: 2353, halfCents: 1177 };

describe('the decide dialog arithmetic (design 3.15, F9 D27)', () => {
  it('halves the way the server does, rounding half up', () => {
    expect(halfCentsOf(2353)).toBe(1177);
    expect(halfCentsOf(1390)).toBe(695);
  });

  it('reads typed amounts in integer cents', () => {
    expect(parseAmount('6.50')).toBe(650);
    expect(parseAmount('$2.6')).toBe(260);
    expect(parseAmount('12')).toBe(1200);
    expect(parseAmount('1.234')).toBeNull();
    expect(parseAmount('-1')).toBeNull();
  });

  it('gives each choice its cents and totals only complete lines', () => {
    expect(choiceCents(line, 'all', '')).toBe(2353);
    expect(choiceCents(line, 'half', '')).toBe(1177);
    expect(choiceCents(line, 'none', '')).toBe(0);
    expect(choiceCents(line, 'other', '10.00')).toBe(1000);
    expect(choiceCents(line, 'other', '30.00')).toBeNull();
    expect(choiceCents(line, null, '')).toBeNull();
    expect(previewTotal([1390, 1177])).toBe(2567);
    expect(previewTotal([1390, null])).toBeNull();
  });

  it('words the button and what the customer will see', () => {
    expect(decideActionLabel(2567, 'credit', false)).toBe('Approve $25.67 as credit');
    expect(decideActionLabel(2353, 'card', false)).toBe('Refund $23.53 to card');
    expect(decideActionLabel(2353, 'card', true)).toBe('Approve $23.53 as credit');
    expect(decideActionLabel(4354, 'sample', false)).toBe('Approve $43.54');
    expect(decideActionLabel(0, 'credit', false)).toBe('Reject request');
    expect(decideActionLabel(null, 'credit', false)).toBe('Decide');
    expect(customerSeesWords(2567, 3743, 'Sorry it arrived cold.')).toBe(
      'Partly approved · $25.67 of $37.43 · Sorry it arrived cold.',
    );
    expect(customerSeesWords(3743, 3743, '')).toBe('Approved · $37.43');
  });

  it('checks texts and words the hourly money stop', () => {
    expect(textProblem('', { required: true, max: 500 }, { empty: 'Write a question.' })).toBe(
      'Write a question.',
    );
    expect(textProblem('short', { required: true, max: 500 }, { empty: 'x' })).toBe(
      'Write at least 10 characters.',
    );
    expect(textProblem('', { required: false, max: 500 }, { empty: 'x' })).toBeNull();
    expect(limitWords('LIMIT_REACHED', 'x')).toBe(
      "You've approved 60 refunds this hour. Ask an admin to take over.",
    );
  });
});

describe("SUPPORT's cap in the decide dialog (A73.6)", () => {
  it('says why the button asks an admin, first, only over the cap', () => {
    expect(overCapWords(10_000)).toBe('Approvals over $100.00 need an admin.');
    expect(withCapLine(['Priya gets $118.12 Foodz credit.'], 10_000, true)).toEqual([
      'Approvals over $100.00 need an admin.',
      'Priya gets $118.12 Foodz credit.',
    ]);
    expect(withCapLine(['Priya gets $7.48 Foodz credit.'], 10_000, false)).toEqual([
      'Priya gets $7.48 Foodz credit.',
    ]);
    expect(withCapLine(['x'], null, true)).toEqual(['x']);
  });
});
