/*
 * The two-factor step in progress (the QR code and key, or the backup codes shown once), kept in
 * this tab's memory so the session's rotation, which draws the card again, doesn't lose it. It
 * belongs to one account: another account signing in on the same tab never gets it back, and it
 * goes on sign-out, when the page goes, and when the card goes outside the rotation. It is never
 * written to the browser's storage.
 */

export type CarriedTwoFactorStep =
  | { kind: 'scan'; qr: boolean[][]; keyWords: string }
  | { kind: 'codes'; codes: string[]; renewed: boolean };

/** How long after the code is sent the card may be drawn again by the session's rotation. */
export const ROTATION_MS = 15_000;

let carried: { owner: string; step: CarriedTwoFactorStep } | null = null;
let rotatingUntil = 0;

/** Keeps `step` for `owner` (the account's id); null forgets it. */
export function carryTwoFactorStep(owner: string, step: CarriedTwoFactorStep | null): void {
  carried = step ? { owner, step } : null;
}

/** The step kept for this account, or null; a step kept for anyone else is dropped. */
export function carriedTwoFactorStep(owner: string): CarriedTwoFactorStep | null {
  if (carried && carried.owner !== owner) carried = null;
  return carried?.step ?? null;
}

/** The code is on its way: the session rotates, and the card may be drawn again meanwhile. */
export function startTwoFactorRotation(now = Date.now()): void {
  rotatingUntil = now + ROTATION_MS;
}

/** The card went: the step goes too, unless the session's rotation is drawing it again. */
export function forgetTwoFactorStepOnUnmount(now = Date.now()): void {
  if (now < rotatingUntil) return;
  carried = null;
}

/** Sign-out, here or in another tab, or the page going: nothing is kept. */
export function forgetTwoFactorStep(): void {
  carried = null;
  rotatingUntil = 0;
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', forgetTwoFactorStep);
