import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { cardFingerprintHash } from './card-fingerprint';

const KEY_A = Buffer.alloc(32, 7).toString('base64');
const KEY_B = Buffer.alloc(32, 9).toString('base64');

describe('the card fingerprint hash (F11 A98.2, T15)', () => {
  it('is an HMAC under a key derived from the field key, never a plain hash', () => {
    const derived = Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(KEY_A, 'base64'),
        Buffer.alloc(0),
        'foodz:card-fingerprint',
        32,
      ),
    );
    const expected = createHmac('sha256', derived).update('fp_sample_shared').digest('hex');
    expect(cardFingerprintHash('fp_sample_shared', KEY_A)).toBe(expected);
    expect(cardFingerprintHash('fp_sample_shared', KEY_A)).not.toBe(
      createHash('sha256').update('foodz-card:fp_sample_shared').digest('hex'),
    );
  });

  it('matches the same card under one key and differs under another', () => {
    expect(cardFingerprintHash('fp_1', KEY_A)).toBe(cardFingerprintHash('fp_1', KEY_A));
    expect(cardFingerprintHash('fp_1', KEY_A)).not.toBe(cardFingerprintHash('fp_2', KEY_A));
    expect(cardFingerprintHash('fp_1', KEY_A)).not.toBe(cardFingerprintHash('fp_1', KEY_B));
  });

  it('refuses a missing or short key', () => {
    expect(() => cardFingerprintHash('fp_1', '')).toThrow(/32 bytes/);
    expect(() => cardFingerprintHash('fp_1', Buffer.alloc(16).toString('base64'))).toThrow(
      /32 bytes/,
    );
  });
});
