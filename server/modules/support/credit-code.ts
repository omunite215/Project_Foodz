import { randomInt } from 'node:crypto';

/*
 * Store-credit codes (M5.2): "CREDIT-" and 12 characters from a secure random source, grouped in
 * fours, from an alphabet without 0, O, 1 or I. 32 letters, 60 bits. The customer applies credit
 * from her list and never needs the code; it is never logged, emailed or shown in full to staff.
 */

export const CREDIT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CREDIT_CODE_FORMAT = /^CREDIT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

export function newCreditCode(pick: (max: number) => number = randomInt): string {
  const chars = Array.from({ length: 12 }, () =>
    CREDIT_ALPHABET.charAt(pick(CREDIT_ALPHABET.length)),
  );
  return `CREDIT-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8).join('')}`;
}
