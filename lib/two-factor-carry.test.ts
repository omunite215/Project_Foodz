import { afterEach, describe, expect, it } from 'vitest';
import {
  type CarriedTwoFactorStep,
  carriedTwoFactorStep,
  carryTwoFactorStep,
  forgetTwoFactorStep,
  forgetTwoFactorStepOnUnmount,
  ROTATION_MS,
  startTwoFactorRotation,
} from './two-factor-carry';

const CODES: CarriedTwoFactorStep = {
  kind: 'codes',
  codes: ['aaaa-bbbb', 'cccc-dddd'],
  renewed: false,
};
const SCAN: CarriedTwoFactorStep = { kind: 'scan', qr: [[true, false]], keyWords: 'JBSW Y3DP' };

describe('the two-factor step kept across the session rotation (security S1)', () => {
  afterEach(() => forgetTwoFactorStep());

  it('comes back for the account that started it', () => {
    carryTwoFactorStep('user-a', CODES);
    expect(carriedTwoFactorStep('user-a')).toEqual(CODES);
  });

  it("never reaches the next account on the same tab, and is dropped once it's asked for", () => {
    carryTwoFactorStep('user-a', SCAN);
    expect(carriedTwoFactorStep('user-b')).toBeNull();
    // A's step is gone, not just hidden from B.
    expect(carriedTwoFactorStep('user-a')).toBeNull();
  });

  it('goes when the card goes, except while the session rotates', () => {
    const now = 1_000_000;
    carryTwoFactorStep('user-a', CODES);
    startTwoFactorRotation(now);
    forgetTwoFactorStepOnUnmount(now + 1_000);
    expect(carriedTwoFactorStep('user-a')).toEqual(CODES);
    forgetTwoFactorStepOnUnmount(now + ROTATION_MS + 1);
    expect(carriedTwoFactorStep('user-a')).toBeNull();
  });

  it('goes when the card goes with no rotation running', () => {
    carryTwoFactorStep('user-a', SCAN);
    forgetTwoFactorStepOnUnmount();
    expect(carriedTwoFactorStep('user-a')).toBeNull();
  });

  it('goes on sign-out, rotation or not', () => {
    carryTwoFactorStep('user-a', CODES);
    startTwoFactorRotation();
    forgetTwoFactorStep();
    expect(carriedTwoFactorStep('user-a')).toBeNull();
    // And a later unmount inside the old window keeps nothing either.
    carryTwoFactorStep('user-a', CODES);
    forgetTwoFactorStepOnUnmount();
    expect(carriedTwoFactorStep('user-a')).toBeNull();
  });
});
