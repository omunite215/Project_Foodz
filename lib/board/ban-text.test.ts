import { describe, expect, it } from 'vitest';
import { banChipText, shortCourierName, signedOutBannerText } from './ban-text';

describe("the board's ban words (F11 4.1.1, 4.1.2)", () => {
  it('names the courier to call, never why', () => {
    expect(banChipText({ kind: 'courier-signed-out', courierName: 'Grace Okafor' })).toBe(
      'Courier signed out · call Grace',
    );
    expect(banChipText({ kind: 'hand-over-by-phone' })).toBe('Confirm hand-over by phone');
    expect(shortCourierName('Grace Okafor')).toBe('Grace O.');
    expect(signedOutBannerText('1073', 'Grace Okafor', '+16175550163')).toBe(
      "Order 1073: Grace O. was signed out and can't finish the delivery. Call Grace on (617) 555-0163.",
    );
    expect(signedOutBannerText('1073', 'Grace', null)).toBe(
      "Order 1073: Grace was signed out and can't finish the delivery. Call Grace.",
    );
  });
});
