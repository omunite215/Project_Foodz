import { describe, expect, it } from 'vitest';
import { keyWordsOf, qrOf, twoFactorState } from './two-factor-rules';

const URI =
  'otpauth://totp/Foodz:priya%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Foodz&digits=6&period=30';

describe('two-factor setup (F11 §12)', () => {
  it('draws the link as a square grid of modules without a quiet zone', () => {
    const grid = qrOf(URI);
    expect(grid.length).toBeGreaterThanOrEqual(21);
    expect(grid.every((row) => row.length === grid.length)).toBe(true);
    // A finder pattern sits in the top-left corner: its first row is seven dark modules.
    expect(grid[0]!.slice(0, 7)).toEqual(Array(7).fill(true));
    expect(qrOf(URI)).toEqual(grid);
  });

  it('writes the key in groups of four, and nothing for a link without one', () => {
    expect(keyWordsOf(URI)).toBe('JBSW Y3DP EHPK 3PXP');
    expect(keyWordsOf('not a link')).toBe('');
  });

  it('keeps staff on, asks Google-only accounts for a password, and sends staff to set it up', () => {
    expect(twoFactorState('customer', true, true)).toEqual({
      on: true,
      canTurnOff: true,
      needsPassword: false,
      staffMustSetUp: false,
    });
    expect(twoFactorState('support', true, true).canTurnOff).toBe(false);
    expect(twoFactorState('kitchen', false, true).staffMustSetUp).toBe(true);
    expect(twoFactorState('customer', false, false).needsPassword).toBe(true);
  });
});
