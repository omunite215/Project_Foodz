import 'server-only';
import { rateLimited } from '@/server/errors';
import { logger } from '@/server/logger';
import { redis, waitUntilReady } from '@/server/redis';

/** How long a slot outlives a crashed server: longer than any read it guards. */
const SLOT_SECONDS = 60;

/**
 * Runs `work` in one of `max` slots a caller has for `name` (F17 L4): a Redis counter, so the cap
 * holds across server instances. Over the cap the call is refused with a 429 before anything
 * runs. The counter expires a minute after it was last taken, so a server that dies mid-read
 * can't keep a slot for good. Like the read limits, it fails open when Redis is down.
 */
export async function inSlot<T>(
  name: string,
  callerKey: string,
  max: number,
  work: () => Promise<T>,
): Promise<T> {
  const key = `inflight:${name}:${callerKey}`;
  const taken = await take(key, name);
  if (taken !== null && taken > max) {
    await release(key);
    throw rateLimited('Several of these are still running. Try again in a moment.', 2);
  }
  try {
    return await work();
  } finally {
    if (taken !== null) await release(key);
  }
}

/** Slots now in use, this one included; null when Redis can't say. */
async function take(key: string, name: string): Promise<number | null> {
  try {
    await waitUntilReady();
    const results = await redis.multi().incr(key).expire(key, SLOT_SECONDS).exec();
    const taken = Number(results?.[0]?.[1]);
    return Number.isFinite(taken) ? taken : null;
  } catch (error) {
    logger.warn({ err: error, name }, 'in-flight cap unavailable');
    return null;
  }
}

async function release(key: string) {
  try {
    // Below zero only if the counter expired mid-read; start again from nothing.
    if ((await redis.decr(key)) < 0) await redis.del(key);
  } catch (error) {
    logger.warn({ err: error }, 'could not release an in-flight slot');
  }
}
