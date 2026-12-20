import { describe, expect, it } from 'vitest';
import { limitError } from './rate-limit';

/* F12 (§16): limits that name the clock time to try again at, in the store's zone. */

describe('limit messages with a clock time', () => {
  it('says when to try again, and carries the instant', () => {
    const now = new Date('2026-12-04T22:30:00Z');
    const error = limitError('campaign.write', 60_000, { now, timeZone: 'America/New_York' });
    expect(error.message).toBe(
      "You've saved a lot of campaign changes this hour. Try again at 5:31 pm.",
    );
    expect(error.retryAfterSeconds).toBe(60);
    expect(error.details).toEqual({ retryAt: '2026-12-04T22:31:00.000Z' });
  });

  it('keeps the coupon limits in their own words', () => {
    const now = new Date('2026-12-04T22:30:00Z');
    const words = (policy: Parameters<typeof limitError>[0]) =>
      limitError(policy, 60_000, { now, timeZone: 'America/New_York' }).message;
    expect(words('coupon.create')).toBe(
      "You've created 20 coupons this hour. Try again at 5:31 pm, or ask another admin.",
    );
    expect(words('coupon.update')).toBe(
      "You've changed a lot of coupons this hour. Try again at 5:31 pm.",
    );
    expect(words('coupon.switch')).toBe(
      "You've switched a lot of coupons on or off this hour. Try again at 5:31 pm.",
    );
    expect(words('coupon.uses')).toBe(
      "You've looked up a lot of uses this hour. Try again at 5:31 pm.",
    );
  });

  it('words the menu admin’s limits (F12.5 §12)', () => {
    const now = new Date('2026-12-04T22:30:00Z');
    const words = (policy: Parameters<typeof limitError>[0]) =>
      limitError(policy, 60_000, { now, timeZone: 'America/New_York' }).message;
    expect(words('menu.save')).toBe(
      "You've saved a lot of dish changes this hour. Try again at 5:31 pm.",
    );
    expect(words('menu.price')).toBe(
      "You've changed 60 prices this hour. Try again at 5:31 pm, or ask another admin.",
    );
    expect(words('menu.state')).toBe(
      "You've hidden or put back a lot of dishes this hour. Try again at 5:31 pm.",
    );
    expect(words('menu.delete')).toBe(
      "You've deleted 20 dishes this hour. Try again at 5:31 pm, or ask another admin.",
    );
    expect(words('menu.order')).toBe(
      "You've saved the menu order a lot this hour. Try again at 5:31 pm.",
    );
    expect(words('menu.undo')).toBe(
      "You've undone a lot of changes this hour. Try again at 5:31 pm.",
    );
  });
});
