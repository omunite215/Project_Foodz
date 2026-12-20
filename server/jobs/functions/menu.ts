import 'server-only';
import { cancelUnpaidForHiddenDish } from '@/server/modules/dishes/service';
import { inngest } from '../client';
import { menuUnpaidCancelRequested } from '../menu-events';

/** F12.5 §15: a hide's unpaid orders that Stripe couldn't settle inline, one step each. */
export const cancelUnpaidForHiddenDishJob = inngest.createFunction(
  { id: 'cancel-unpaid-for-hidden-dish', triggers: [menuUnpaidCancelRequested], retries: 6 },
  async ({ event, step }) => {
    const { dishId, eventId, orderIds, by } = event.data;
    return Promise.all(
      orderIds.map((orderId) =>
        step.run(`cancel ${orderId}`, () =>
          cancelUnpaidForHiddenDish({ dishId, eventId, orderId, by }),
        ),
      ),
    );
  },
);
