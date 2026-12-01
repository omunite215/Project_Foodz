import 'server-only';
import { runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { cardFingerprintHash } from '@/server/security/card-fingerprint';
import * as repo from './repo';

/*
 * A98.2: the shared-card flag compares hashes of Stripe's card fingerprint, written only for
 * live-mode cards (test mode records nothing). Only a keyed hash is kept (T15), never the
 * fingerprint itself.
 */

export const fingerprintHash = (fingerprint: string) => cardFingerprintHash(fingerprint);

export async function recordCardFingerprint(
  userId: string,
  fingerprint: string,
  source: 'payment' | 'saved-card',
): Promise<void> {
  try {
    await runAsSystem('card fingerprint', (ctx) =>
      repo.recordCardFingerprint(ctx, userId, fingerprintHash(fingerprint), source),
    );
  } catch (error) {
    // Only the flag misses this card; the payment stands.
    logger.warn({ err: error }, 'card fingerprint not recorded');
  }
}
