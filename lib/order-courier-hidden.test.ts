import { describe, expect, it } from 'vitest';
import type { CustomerDispatchView } from '@/server/modules/delivery/schema';
import { orderViewFixture } from '@/components/orders/orders.fixtures';
import { courierHidden, courierShown, stepLine } from './order-progress';
import { codeHelpText } from './order-tracking';

/* F11 S6.2 (review S4): a courier signed out mid-delivery is named nowhere on her page. */

const GRACE: NonNullable<CustomerDispatchView['courier']> = {
  firstName: 'Grace',
  photoUrl: null,
  photoExpiresAt: null,
  vehicle: 'BICYCLE',
  vehicleWords: 'Bicycle',
  plate: null,
  rating: null,
};

const carrying = (problem: 'courier-signed-out' | null) =>
  orderViewFixture({
    status: 'PICKED_UP',
    progress: {
      ...orderViewFixture().progress,
      dispatch: { state: 'pickedUp', courier: GRACE, changed: false },
      delivery: { problem },
    },
  });

describe('a courier signed out mid-delivery (review S4)', () => {
  it('names the courier as usual while the delivery goes well', () => {
    const view = courierHidden(carrying(null));
    expect(courierShown(view)?.firstName).toBe('Grace');
    expect(stepLine(view, 'pickedUp', false)).toBe('Grace is bringing your order.');
  });

  it('drops the courier from the line, the timeline and the code card', () => {
    const view = courierHidden(carrying('courier-signed-out'));
    expect(courierShown(view)).toBeNull();
    expect(stepLine(view, 'pickedUp', false)).not.toMatch(/Grace/);
    expect(codeHelpText(null)).toBe(
      "Give this code at the door when your food arrives. Don't share it before then.",
    );
  });
});
