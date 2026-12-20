import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashKeyDistinct } from './key-checks';
import { emailAddressHash, idNumberHash } from './keyed-hash';

describe('idNumberHash', () => {
  const key = randomBytes(32);

  it('gives the same number the same value and different numbers different ones', () => {
    expect(idNumberHash('S48204821', key)).toBe(idNumberHash('S48204821', key));
    expect(idNumberHash('S48204821', key)).not.toBe(idNumberHash('S48204822', key));
  });

  it('depends on the key and never contains the number', () => {
    expect(idNumberHash('S48204821', key)).not.toBe(idNumberHash('S48204821', randomBytes(32)));
    expect(idNumberHash('S48204821', key)).not.toContain('4821');
  });

  it('refuses the encryption key used as the hash key', () => {
    const same = randomBytes(32).toString('base64');
    expect(hashKeyDistinct({ ID_NUMBER_HASH_KEY: same, FIELD_ENCRYPTION_KEY: same })).toBe(false);
    expect(
      hashKeyDistinct({
        ID_NUMBER_HASH_KEY: same,
        FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      }),
    ).toBe(true);
  });

  it('refuses to run without its key', () => {
    const saved = process.env.ID_NUMBER_HASH_KEY;
    delete process.env.ID_NUMBER_HASH_KEY;
    try {
      expect(() => idNumberHash('S48204821')).toThrow(/ID_NUMBER_HASH_KEY/);
    } finally {
      if (saved !== undefined) process.env.ID_NUMBER_HASH_KEY = saved;
    }
  });
});

describe('emailAddressHash (F17 §2.4)', () => {
  const key = randomBytes(32);

  it('treats case and spaces as the same address, and different addresses differently', () => {
    expect(emailAddressHash('  Maya@Example.com ', key)).toEqual(
      emailAddressHash('maya@example.com', key),
    );
    expect(emailAddressHash('maya@example.com', key)).not.toEqual(
      emailAddressHash('mila@example.com', key),
    );
    expect(emailAddressHash('maya@example.com', key)).toHaveLength(32);
  });

  it('depends on the key', () => {
    expect(emailAddressHash('maya@example.com', key)).not.toEqual(
      emailAddressHash('maya@example.com', randomBytes(32)),
    );
  });
});

/** Five random keys, all different. */
const keys = () => ({
  FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  ID_NUMBER_HASH_KEY: randomBytes(32).toString('base64'),
  EMAIL_ADDRESS_HASH_KEY: randomBytes(32).toString('base64'),
  UNSUBSCRIBE_TOKEN_KEY: randomBytes(32).toString('base64'),
  UNSUBSCRIBE_TOKEN_KEY_PREVIOUS: randomBytes(32).toString('base64'),
});

describe('hashKeyDistinct across every key (F17 §22.1)', () => {
  it('accepts five different keys and refuses any two that are the same', () => {
    expect(hashKeyDistinct(keys())).toBe(true);
    const names = Object.keys(keys()) as (keyof ReturnType<typeof keys>)[];
    for (const first of names) {
      for (const second of names) {
        if (first === second) continue;
        const env = keys();
        env[second] = env[first];
        expect(hashKeyDistinct(env), `${first} = ${second}`).toBe(false);
      }
    }
  });

  it('leaves keys that are not set to their own checks', () => {
    const { UNSUBSCRIBE_TOKEN_KEY_PREVIOUS: _unused, ...rest } = keys();
    expect(hashKeyDistinct(rest)).toBe(true);
  });
});
