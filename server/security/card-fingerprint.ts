import { createHmac, hkdfSync } from 'node:crypto';

/*
 * The shared-card flag's stored value (F11 A98.2, T15): HMAC-SHA256 of Stripe's card fingerprint
 * under a key derived from the field key, so a copy of the table can't be matched against a list
 * of fingerprints without the key. No `server-only` marker: the users seed hashes its sample
 * card with it too.
 */

function fingerprintKey(raw = process.env.FIELD_ENCRYPTION_KEY): Buffer {
  const key = raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) throw new Error('FIELD_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'foodz:card-fingerprint', 32));
}

export function cardFingerprintHash(fingerprint: string, raw?: string): string {
  return createHmac('sha256', fingerprintKey(raw)).update(fingerprint).digest('hex');
}
