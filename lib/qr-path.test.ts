import { describe, expect, it } from 'vitest';
import { qrPath } from './qr-path';

describe('the QR code path (F11 design 5, D22)', () => {
  it('draws each run of dark modules once, offset by the 4-module quiet zone', () => {
    expect(
      qrPath([
        [true, true, false],
        [false, true, true],
      ]),
    ).toBe('M4 4h2v1h-2zM5 5h2v1h-2z');
  });

  it('draws nothing for an empty grid', () => {
    expect(qrPath([[false, false]])).toBe('');
  });
});
