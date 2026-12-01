import { encode } from 'uqr';
import { isStaff, type Role } from '@/server/auth/roles';
import type { TwoFactorState } from './schema';

/* The pure parts of two-factor setup (F11 §12): the state the account page reads, the QR grid and the key. */

export function twoFactorState(role: Role, on: boolean, hasPassword: boolean): TwoFactorState {
  const staff = isStaff(role);
  return {
    on,
    canTurnOff: on && !staff,
    needsPassword: !hasPassword,
    staffMustSetUp: staff && !on,
  };
}

/** The authenticator link as QR modules, without the quiet zone (the client draws it). */
export const qrOf = (uri: string): boolean[][] => encode(uri, { ecc: 'M', border: 0 }).data;

/** The secret from the link, in groups of four for typing in. */
export const keyWordsOf = (uri: string): string =>
  (URL.canParse(uri) ? (new URL(uri).searchParams.get('secret') ?? '') : '')
    .match(/.{1,4}/g)
    ?.join(' ') ?? '';
