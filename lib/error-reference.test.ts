import { describe, expect, it } from 'vitest';
import { errorReference } from './error-reference';

describe('errorReference', () => {
  it("gives a server error's digest", () => {
    expect(errorReference(Object.assign(new Error('x'), { digest: '2871503394' }))).toBe(
      '2871503394',
    );
  });

  it('gives nothing for a browser error, a value that is not an error, or an odd digest', () => {
    expect(errorReference(new Error('x'))).toBeNull();
    expect(errorReference('boom')).toBeNull();
    expect(errorReference(null)).toBeNull();
    expect(errorReference({ digest: 42 })).toBeNull();
    expect(errorReference({ digest: '<script>' })).toBeNull();
    expect(errorReference({ digest: 'a'.repeat(65) })).toBeNull();
  });
});
