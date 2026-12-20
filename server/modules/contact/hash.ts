import 'server-only';
import { createHmac, hkdfSync } from 'node:crypto';
import { networkOf } from '@/server/client-ip';
import { contactKeyDistinct } from '@/server/security/key-checks';

/*
 * F14 §3.2: the sender's network, as a keyed hash. Limiter keys are `net:<hash>` and the
 * database's backstop counts the same value, so no raw address reaches Redis or a table. The key
 * is CONTACT_HASH_KEY, or one derived from FIELD_ENCRYPTION_KEY for this use alone.
 */

function contactKey(env = process.env): Buffer {
  if (!contactKeyDistinct(env)) {
    throw new Error(
      'CONTACT_HASH_KEY must differ from FIELD_ENCRYPTION_KEY and ID_NUMBER_HASH_KEY',
    );
  }
  if (env.CONTACT_HASH_KEY) {
    const key = Buffer.from(env.CONTACT_HASH_KEY, 'base64');
    if (key.length !== 32) throw new Error('CONTACT_HASH_KEY must be 32 bytes, base64-encoded');
    return key;
  }
  const field = Buffer.from(env.FIELD_ENCRYPTION_KEY ?? '', 'base64');
  if (field.length !== 32) throw new Error('FIELD_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return Buffer.from(hkdfSync('sha256', field, Buffer.alloc(0), 'foodz:contact-hash:v1', 32));
}

export function networkHash(ip: string): string {
  return createHmac('sha256', contactKey())
    .update(`network:v1:${networkOf(ip)}`)
    .digest('base64url');
}
