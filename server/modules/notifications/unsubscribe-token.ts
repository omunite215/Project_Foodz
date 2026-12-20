import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  type ListName,
  listByByte,
  UNSUBSCRIBE_LISTS,
} from '@/lib/notifications/unsubscribe-lists';

/*
 * F17 §7.1: the one-click token. Bytes: 0x01 (version) · list · account id (16) · MAC (16) = 34
 * bytes, base64url without padding = 46 characters. The MAC is the first 16 bytes of
 * HMAC-SHA256 under UNSUBSCRIBE_TOKEN_KEY over a domain prefix, the version, the list and the
 * account id. Nothing is stored: a token is checked by recomputing its MAC, under the current
 * key or, while rotating, the previous one. It only ever turns its one list off.
 */

const VERSION = 0x01;
const DOMAIN = Buffer.from('foodz/unsubscribe/v1\0', 'utf8');
export const TOKEN_LENGTH = 46;

export const unsubscribeTokenSchema = z
  .string()
  .length(TOKEN_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/);

function keyFrom(raw: string | undefined): Buffer | null {
  if (!raw) return null;
  const key = Buffer.from(raw, 'base64');
  return key.length === 32 ? key : null;
}

function signingKey(): Buffer {
  const key = keyFrom(process.env.UNSUBSCRIBE_TOKEN_KEY);
  if (!key) throw new Error('UNSUBSCRIBE_TOKEN_KEY must be 32 bytes, base64-encoded');
  return key;
}

function verifyingKeys(): Buffer[] {
  return [
    keyFrom(process.env.UNSUBSCRIBE_TOKEN_KEY),
    keyFrom(process.env.UNSUBSCRIBE_TOKEN_KEY_PREVIOUS),
  ].filter((key): key is Buffer => key !== null);
}

const mac = (key: Buffer, payload: Buffer) =>
  createHmac('sha256', key).update(DOMAIN).update(payload).digest().subarray(0, 16);

const uuidBytes = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex');
const uuidText = (bytes: Buffer) => {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export function makeUnsubscribeToken(list: ListName, userId: string, key = signingKey()): string {
  const id = uuidBytes(userId);
  if (id.length !== 16) throw new Error('not an account id');
  const payload = Buffer.concat([Buffer.from([VERSION, UNSUBSCRIBE_LISTS[list].byte]), id]);
  return Buffer.concat([payload, mac(key, payload)]).toString('base64url');
}

export type TokenCheck = { ok: true; list: ListName; userId: string } | { ok: false };

/** Valid only with the right length, version, a known list and a matching MAC. */
export function readUnsubscribeToken(token: string, keys = verifyingKeys()): TokenCheck {
  if (!unsubscribeTokenSchema.safeParse(token).success) return { ok: false };
  const bytes = Buffer.from(token, 'base64url');
  if (bytes.length !== 34 || bytes[0] !== VERSION) return { ok: false };
  const list = listByByte(bytes[1] ?? -1);
  if (!list) return { ok: false };
  const payload = bytes.subarray(0, 18);
  const given = bytes.subarray(18);
  const matches = keys.some((key) => {
    const expected = mac(key, payload);
    return expected.length === given.length && timingSafeEqual(expected, given);
  });
  return matches ? { ok: true, list, userId: uuidText(bytes.subarray(2, 18)) } : { ok: false };
}
