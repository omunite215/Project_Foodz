import { CHANNEL_OVERLAP_MS, CHANNEL_PERIOD_MS, channelPeriod, periodChannel } from './channels';

/** The part of the pusher-js client the registry needs; small enough to fake in tests. */
export interface ChannelClient {
  subscribe(channel: string): {
    bind(event: string, callback: (data: unknown) => void): unknown;
    unbind(event: string, callback: (data: unknown) => void): unknown;
  };
  unsubscribe(channel: string): void;
  channel?(name: string): { subscribed: boolean } | undefined;
}

export interface RegistryClock {
  now(): number;
  /** Runs `work` after `ms`; the answer cancels it. */
  later(work: () => void, ms: number): () => void;
}

const systemClock: RegistryClock = {
  now: () => Date.now(),
  later: (work, ms) => {
    const timer = setTimeout(work, ms);
    return () => clearTimeout(timer);
  },
};

type Callback = (data: unknown) => void;
interface Binding {
  event: string;
  callback: Callback;
}
type Subscription = ReturnType<ChannelClient['subscribe']>;
interface Entry {
  bindings: Set<Binding>;
  periods: Map<number, Subscription>;
  cancel: (() => void) | undefined;
}

export type Listen = ((channel: string, event: string, callback: Callback) => () => void) & {
  /** Whether the channel's current period name is subscribed. */
  subscribed(channel: string): boolean;
};

/**
 * Several components can listen to the same channel (a badge and a page, say). The channel is
 * subscribed on the first listener and left only when the last one goes away. Underneath, each
 * channel is the name of its current period (channels.ts): the registry joins the next period's
 * name shortly before each change and leaves the old one shortly after, so listeners never see
 * the renewal.
 */
export function createSubscriptionRegistry(
  client: ChannelClient,
  clock: RegistryClock = systemClock,
): Listen {
  const entries = new Map<string, Entry>();

  const join = (channel: string, entry: Entry, period: number) => {
    if (entry.periods.has(period)) return;
    const subscription = client.subscribe(periodChannel(channel, period));
    for (const { event, callback } of entry.bindings) subscription.bind(event, callback);
    entry.periods.set(period, subscription);
  };

  const leave = (channel: string, entry: Entry, period: number) => {
    const subscription = entry.periods.get(period);
    if (!subscription) return;
    for (const { event, callback } of entry.bindings) subscription.unbind(event, callback);
    entry.periods.delete(period);
    client.unsubscribe(periodChannel(channel, period));
  };

  const tick = (channel: string, entry: Entry) => {
    const now = clock.now();
    const current = channelPeriod(now);
    const start = current * CHANNEL_PERIOD_MS;
    const next = start + CHANNEL_PERIOD_MS;
    const wanted = new Set([current]);
    if (now >= next - CHANNEL_OVERLAP_MS) wanted.add(current + 1);
    // The last period is kept a little after the change, but only if it is already held.
    if (now < start + CHANNEL_OVERLAP_MS && entry.periods.has(current - 1)) wanted.add(current - 1);
    for (const period of wanted) join(channel, entry, period);
    for (const period of entry.periods.keys()) {
      if (!wanted.has(period)) leave(channel, entry, period);
    }
    const waits = [start + CHANNEL_OVERLAP_MS, next - CHANNEL_OVERLAP_MS, next]
      .map((at) => at - now)
      .filter((wait) => wait > 0);
    entry.cancel = clock.later(() => tick(channel, entry), Math.max(250, Math.min(...waits)));
  };

  const listen = (channel: string, event: string, callback: Callback) => {
    const binding: Binding = { event, callback };
    let entry = entries.get(channel);
    if (entry) {
      entry.bindings.add(binding);
      for (const subscription of entry.periods.values()) subscription.bind(event, callback);
    } else {
      entry = { bindings: new Set([binding]), periods: new Map(), cancel: undefined };
      entries.set(channel, entry);
      tick(channel, entry);
    }
    const held = entry;

    let active = true;
    return function stop() {
      if (!active) return;
      active = false;
      held.bindings.delete(binding);
      for (const subscription of held.periods.values()) subscription.unbind(event, callback);
      if (held.bindings.size > 0) return;
      held.cancel?.();
      for (const period of held.periods.keys()) leave(channel, held, period);
      entries.delete(channel);
    };
  };

  return Object.assign(listen, {
    subscribed(channel: string) {
      const name = periodChannel(channel, channelPeriod(clock.now()));
      return Boolean(entries.has(channel) && client.channel?.(name)?.subscribed);
    },
  });
}
