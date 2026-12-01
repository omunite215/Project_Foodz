import { describe, expect, it, vi } from 'vitest';
import { CHANNEL_PERIOD_MS } from './channels';
import {
  type ChannelClient,
  createSubscriptionRegistry,
  type RegistryClock,
} from './subscriptions';

function fakeClient() {
  const bound = new Map<string, Set<(data: unknown) => void>>();
  const subscribed = new Set<string>();
  const unsubscribe = vi.fn<(channel: string) => void>(
    (channel) => void subscribed.delete(channel),
  );
  const client: ChannelClient = {
    subscribe: (channel) => {
      subscribed.add(channel);
      return {
        bind: (event, callback) => {
          const key = `${channel}:${event}`;
          bound.set(key, (bound.get(key) ?? new Set()).add(callback));
        },
        unbind: (event, callback) => bound.get(`${channel}:${event}`)?.delete(callback),
      };
    },
    unsubscribe,
    channel: (name) => (subscribed.has(name) ? { subscribed: true } : undefined),
  };
  const emit = (channel: string, event: string, data: unknown) => {
    for (const callback of bound.get(`${channel}:${event}`) ?? []) callback(data);
  };
  return { client, subscribed, unsubscribe, emit };
}

/** A clock the test moves by hand; timers fire when it passes them. */
function fakeClock(startMs: number) {
  let now = startMs;
  let timers: { at: number; work: () => void; id: number }[] = [];
  let next = 0;
  const clock: RegistryClock = {
    now: () => now,
    later: (work, ms) => {
      next += 1;
      const id = next;
      timers.push({ at: now + ms, work, id });
      return () => {
        timers = timers.filter((timer) => timer.id !== id);
      };
    },
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((timer) => timer.at <= until).toSorted((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((timer) => timer !== due);
      now = due.at;
      due.work();
    }
    now = until;
  };
  return { clock, advance, pending: () => timers.length };
}

// Ten seconds into period 1000.
const START = 1000 * CHANNEL_PERIOD_MS + 10_000;

describe('subscription registry', () => {
  it('delivers events to every listener of a channel', () => {
    const { client, emit } = fakeClient();
    const { clock } = fakeClock(START);
    const listen = createSubscriptionRegistry(client, clock);
    const badge = vi.fn<(data: unknown) => void>();
    const page = vi.fn<(data: unknown) => void>();

    listen('private-user-1', 'notification.created', badge);
    listen('private-user-1', 'notification.created', page);
    emit('private-user-1.e1000', 'notification.created', { id: 'n1' });

    expect(badge).toHaveBeenCalledWith({ id: 'n1' });
    expect(page).toHaveBeenCalledWith({ id: 'n1' });
    expect(listen.subscribed('private-user-1')).toBe(true);
  });

  it('stays subscribed until the last listener stops', () => {
    const { client, subscribed, emit } = fakeClient();
    const { clock, pending } = fakeClock(START);
    const listen = createSubscriptionRegistry(client, clock);
    const badge = vi.fn<(data: unknown) => void>();
    const page = vi.fn<(data: unknown) => void>();

    const stopBadge = listen('private-user-1', 'notification.created', badge);
    const stopPage = listen('private-user-1', 'notification.created', page);

    stopPage();
    expect(subscribed.has('private-user-1.e1000')).toBe(true);
    emit('private-user-1.e1000', 'notification.created', {});
    expect(page).not.toHaveBeenCalled();
    expect(badge).toHaveBeenCalledTimes(1);

    stopBadge();
    expect(subscribed.size).toBe(0);
    expect(pending()).toBe(0);
  });

  it('ignores a second stop call', () => {
    const { client, unsubscribe } = fakeClient();
    const { clock } = fakeClock(START);
    const listen = createSubscriptionRegistry(client, clock);
    const stopFirst = listen('private-ops', 'order.status-changed', () => {});
    listen('private-ops', 'order.status-changed', () => {});

    stopFirst();
    stopFirst();

    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('joins the next period before the change and leaves the last one after it (F11 Y3.2)', () => {
    const { client, subscribed, emit } = fakeClient();
    const { clock, advance } = fakeClock(START);
    const listen = createSubscriptionRegistry(client, clock);
    const heard = vi.fn<(data: unknown) => void>();
    listen('private-ops', 'order.board-changed', heard);
    expect([...subscribed]).toEqual(['private-ops.e1000']);

    // 10 s before the change: both names held.
    advance(10_000);
    expect([...subscribed].toSorted()).toEqual(['private-ops.e1000', 'private-ops.e1001']);
    emit('private-ops.e1001', 'order.board-changed', { n: 1 });
    emit('private-ops.e1000', 'order.board-changed', { n: 2 });
    expect(heard).toHaveBeenCalledTimes(2);

    // 10 s after the change: only the new one.
    advance(20_000);
    expect([...subscribed]).toEqual(['private-ops.e1001']);

    // A whole period later the registry has moved on again by itself.
    advance(CHANNEL_PERIOD_MS);
    expect([...subscribed]).toEqual(['private-ops.e1002']);
    expect(listen.subscribed('private-ops')).toBe(true);
  });

  it('binds a late listener on every name already held', () => {
    const { client, emit } = fakeClient();
    const { clock, advance } = fakeClock(START);
    const listen = createSubscriptionRegistry(client, clock);
    listen('private-ops', 'order.board-changed', () => {});
    advance(10_000);
    const late = vi.fn<(data: unknown) => void>();
    listen('private-ops', 'order.board-changed', late);
    emit('private-ops.e1000', 'order.board-changed', {});
    emit('private-ops.e1001', 'order.board-changed', {});
    expect(late).toHaveBeenCalledTimes(2);
  });
});
