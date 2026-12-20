import 'server-only';
import Redis from 'ioredis';
import { redisOptions } from './redis-options';

declare global {
  var foodzRedis: Redis | undefined;
}

export const redis =
  globalThis.foodzRedis ??
  new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6380', redisOptions());

if (process.env.NODE_ENV !== 'production') globalThis.foodzRedis = redis;

interface ReadyEmitter {
  status: string;
  once(event: 'ready', listener: () => void): unknown;
  off(event: 'ready', listener: () => void): unknown;
}

/**
 * How long a request waits for a connection that is still opening: 1.5 s, or
 * REDIS_READY_TIMEOUT_MS (at most 10 s; the cold-start test gives a busy test machine longer).
 */
function readyTimeoutMs(): number {
  const ms = Number(process.env.REDIS_READY_TIMEOUT_MS);
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 10_000) : 1500;
}

/**
 * Waits briefly for the connection to open. Without the offline queue, a command sent while a
 * fresh instance (a cold start) is still connecting would fail as if Redis were down.
 */
export function waitUntilReady(
  client: ReadyEmitter = redis,
  timeoutMs = readyTimeoutMs(),
): Promise<void> {
  if (client.status === 'ready') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onReady = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      client.off('ready', onReady);
      reject(new Error('Redis is not ready'));
    }, timeoutMs);
    client.once('ready', onReady);
  });
}
