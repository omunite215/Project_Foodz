import 'server-only';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { logger } from '@/server/logger';
import { redis, waitUntilReady } from '@/server/redis';

/*
 * How many carts hold a dish, or one flavor of it, right now: the menu screen warns before a
 * dish is hidden or a flavor removed while people have it in their carts. Each dish and flavor
 * has a sorted set of carts scored by when the cart was last seen; carts not seen for
 * OPEN_CART_MINUTES drop out.
 *
 * A cart is stored only as an HMAC of its token under a salt that changes every store day, so a
 * member can't be turned back into a token, or matched to the same cart on another day.
 */

export const OPEN_CART_MINUTES = 30;
export const OPEN_CART_CAP = 5000;

export interface OpenCartLine {
  dishId: string;
  flavors: readonly string[];
}

const WINDOW_MS = OPEN_CART_MINUTES * 60_000;
const SALT_SECONDS = 2 * 24 * 60 * 60;

const storeDay = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function storeDateOf(now: Date): string {
  const parts = Object.fromEntries(storeDay.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const dishKey = (dishId: string) => `opencarts:dish:${dishId}`;

const flavorKey = (dishId: string, flavor: string) =>
  `opencarts:flavor:${dishId}:${createHash('sha256').update(flavor.toLowerCase()).digest('hex')}`;

/** The first instance to ask on a store day picks the salt; everyone reads that one back. */
async function dailySalt(now: Date): Promise<string> {
  const key = `opencarts:salt:${storeDateOf(now)}`;
  await redis.set(key, randomBytes(32).toString('hex'), 'EX', SALT_SECONDS, 'NX');
  const salt = await redis.get(key);
  if (!salt) throw new Error('the open-cart salt was not stored');
  return salt;
}

/** Records that a cart holds these lines. Never throws: the count is a hint, not a record. */
export async function noteOpenCart(
  token: string,
  lines: readonly OpenCartLine[],
  now = new Date(),
): Promise<void> {
  if (lines.length === 0) return;
  try {
    await waitUntilReady();
    const member = createHmac('sha256', await dailySalt(now))
      .update(token)
      .digest('hex');
    // A dish in two lines, or a flavor picked twice, is one key: a cart counts once per dish.
    const keys = new Set<string>();
    for (const line of lines) {
      keys.add(dishKey(line.dishId));
      for (const flavor of line.flavors) keys.add(flavorKey(line.dishId, flavor));
    }
    const at = now.getTime();
    const batch = redis.multi();
    for (const key of keys) {
      batch
        .zadd(key, at, member)
        .zremrangebyscore(key, '-inf', at - WINDOW_MS)
        // Keeps the most recently seen carts.
        .zremrangebyrank(key, 0, -(OPEN_CART_CAP + 1))
        .expire(key, OPEN_CART_MINUTES * 60);
    }
    const results = await batch.exec();
    if (results?.some(([error]) => error)) logger.warn('could not note every open cart line');
  } catch (error) {
    logger.warn({ err: error }, 'could not note an open cart');
  }
}

/** Carts seen in the last OPEN_CART_MINUTES holding the dish (or flavor); null when unknown. */
export async function countOpenCarts(
  dishId: string,
  flavor?: string,
  now = new Date(),
): Promise<number | null> {
  try {
    await waitUntilReady();
    const key = flavor === undefined ? dishKey(dishId) : flavorKey(dishId, flavor);
    const since = now.getTime() - WINDOW_MS;
    await redis.zremrangebyscore(key, '-inf', since);
    return await redis.zcount(key, `(${since}`, '+inf');
  } catch (error) {
    logger.warn({ err: error }, 'could not count open carts');
    return null;
  }
}
