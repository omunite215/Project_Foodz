import { describe, expect, it } from 'vitest';
import { storageSettings } from '../../prisma/seeding/settings';

/*
 * What the seed records for the dish functions' photo check (F12.5 security S3): the public
 * storage's address without its trailing slash, and production refusing plain http.
 */

describe('the storage settings the seed records', () => {
  it('takes https anywhere and plain http on this machine outside production', () => {
    expect(storageSettings({ S3_PUBLIC_URL: 'https://foodz.example/media/' })).toEqual({
      photoBase: 'https://foodz.example/media',
      deployment: 'local',
    });
    expect(
      storageSettings({ S3_PUBLIC_URL: 'http://127.0.0.1:9000/foodz-public' })?.photoBase,
    ).toBe('http://127.0.0.1:9000/foodz-public');
    expect(
      storageSettings({
        S3_PUBLIC_URL: 'https://foodz.example/media',
        FOODZ_DEPLOYMENT: 'production',
      }),
    ).toEqual({ photoBase: 'https://foodz.example/media', deployment: 'production' });
  });

  it('records nothing without an address, and refuses one it would never match', () => {
    expect(storageSettings({})).toBeNull();
    expect(storageSettings({ S3_PUBLIC_URL: '  ' })).toBeNull();
    expect(() => storageSettings({ S3_PUBLIC_URL: 'http://files.example/media' })).toThrow(/https/);
    expect(() => storageSettings({ S3_PUBLIC_URL: 'not an address' })).toThrow(/address/);
    expect(() =>
      storageSettings({
        S3_PUBLIC_URL: 'http://localhost:9000/foodz-public',
        FOODZ_DEPLOYMENT: 'production',
      }),
    ).toThrow(/production/);
  });
});
