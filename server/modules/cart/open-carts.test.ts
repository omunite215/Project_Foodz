import { beforeEach, describe, expect, it, vi } from 'vitest';

type Bound = number | string;

const bounds = vi.hoisted(() => ({
  above: (score: number, bound: Bound) => {
    if (bound === '-inf') return true;
    if (typeof bound === 'string' && bound.startsWith('(')) return score > Number(bound.slice(1));
    return score >= Number(bound);
  },
  below: (score: number, bound: Bound) => {
    if (bound === '+inf') return true;
    if (typeof bound === 'string' && bound.startsWith('(')) return score < Number(bound.slice(1));
    return score <= Number(bound);
  },
}));

/** Just enough of Redis for the open-cart sets: strings with NX, sorted sets and MULTI. */
const fake = vi.hoisted(() => {
  const strings = new Map<string, string>();
  const sets = new Map<string, Map<string, number>>();
  const ttls = new Map<string, number>();
  const state = { failing: false };

  const check = () => {
    if (state.failing) throw new Error('connection refused');
  };
  const zset = (key: string) => {
    let set = sets.get(key);
    if (!set) {
      set = new Map();
      sets.set(key, set);
    }
    return set;
  };
  const { above, below } = bounds;

  const ops = {
    zadd(key: string, score: number, member: string) {
      const set = zset(key);
      const added = set.has(member) ? 0 : 1;
      set.set(member, score);
      return added;
    },
    zremrangebyscore(key: string, min: Bound, max: Bound) {
      const set = zset(key);
      let removed = 0;
      for (const [member, score] of set) {
        if (above(score, min) && below(score, max)) {
          set.delete(member);
          removed++;
        }
      }
      return removed;
    },
    zremrangebyrank(key: string, start: number, stop: number) {
      const set = zset(key);
      const ranked = [...set].toSorted((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
      // Redis rules: negative ranks count from the end, and a range ending before 0 is empty.
      const from = Math.max(0, start < 0 ? ranked.length + start : start);
      const to = stop < 0 ? ranked.length + stop : stop;
      const doomed = to < from ? [] : ranked.slice(from, to + 1);
      for (const [member] of doomed) set.delete(member);
      return doomed.length;
    },
    zcount(key: string, min: Bound, max: Bound) {
      return [...zset(key).values()].filter((s) => above(s, min) && below(s, max)).length;
    },
    expire(key: string, seconds: number) {
      ttls.set(key, seconds);
      return 1;
    },
  };

  const redis = {
    async set(key: string, value: string, _ex: 'EX', seconds: number, _nx: 'NX') {
      check();
      if (strings.has(key)) return null;
      strings.set(key, value);
      ttls.set(key, seconds);
      return 'OK';
    },
    async get(key: string) {
      check();
      return strings.get(key) ?? null;
    },
    async zremrangebyscore(key: string, min: Bound, max: Bound) {
      check();
      return ops.zremrangebyscore(key, min, max);
    },
    async zcount(key: string, min: Bound, max: Bound) {
      check();
      return ops.zcount(key, min, max);
    },
    multi() {
      const queued: (() => number)[] = [];
      const chain = {
        zadd: (key: string, score: number, member: string) => {
          queued.push(() => ops.zadd(key, score, member));
          return chain;
        },
        zremrangebyscore: (key: string, min: Bound, max: Bound) => {
          queued.push(() => ops.zremrangebyscore(key, min, max));
          return chain;
        },
        zremrangebyrank: (key: string, start: number, stop: number) => {
          queued.push(() => ops.zremrangebyrank(key, start, stop));
          return chain;
        },
        expire: (key: string, seconds: number) => {
          queued.push(() => ops.expire(key, seconds));
          return chain;
        },
        async exec() {
          check();
          return queued.map((run): [Error | null, number] => [null, run()]);
        },
      };
      return chain;
    },
  };

  return {
    redis,
    strings,
    sets,
    ttls,
    state,
    reset() {
      strings.clear();
      sets.clear();
      ttls.clear();
      state.failing = false;
    },
  };
});

const waitUntilReady = vi.hoisted(() => vi.fn<() => Promise<void>>(async () => {}));
const warn = vi.hoisted(() => vi.fn<(...args: unknown[]) => void>());

vi.mock('@/server/redis', () => ({ redis: fake.redis, waitUntilReady }));
vi.mock('@/server/logger', () => ({
  logger: { warn, error: vi.fn<() => void>(), info: vi.fn<() => void>() },
}));

const { OPEN_CART_CAP, OPEN_CART_MINUTES, countOpenCarts, noteOpenCart } =
  await import('./open-carts');

const T = new Date('2026-12-08T17:00:00Z');
const MINUTE = 60_000;
const later = (minutes: number) => new Date(T.getTime() + minutes * MINUTE);
const TOKEN = 'cart-token-7f3a9c';
const DISH_KEY = 'opencarts:dish:dish-1';

beforeEach(() => {
  fake.reset();
  waitUntilReady.mockReset();
  waitUntilReady.mockResolvedValue(undefined);
  warn.mockReset();
});

describe('noteOpenCart and countOpenCarts', () => {
  it('counts a cart once however often it is seen', async () => {
    await noteOpenCart(TOKEN, [{ dishId: 'dish-1', flavors: [] }], T);
    await noteOpenCart(TOKEN, [{ dishId: 'dish-1', flavors: [] }], later(5));

    expect(fake.sets.get(DISH_KEY)?.size).toBe(1);
    expect(await countOpenCarts('dish-1', undefined, later(5))).toBe(1);
    // Seeing it again restarts its 30 minutes.
    expect(await countOpenCarts('dish-1', undefined, later(32))).toBe(1);
  });

  it('counts different carts separately', async () => {
    await noteOpenCart('cart-a', [{ dishId: 'dish-1', flavors: [] }], T);
    await noteOpenCart('cart-b', [{ dishId: 'dish-1', flavors: [] }], T);
    expect(await countOpenCarts('dish-1', undefined, T)).toBe(2);
    expect(await countOpenCarts('dish-2', undefined, T)).toBe(0);
  });

  it('counts a cart once per dish, and per flavor regardless of case', async () => {
    await noteOpenCart(
      TOKEN,
      [
        { dishId: 'dish-1', flavors: ['Spicy'] },
        { dishId: 'dish-1', flavors: ['Mild', 'spicy'] },
        { dishId: 'dish-2', flavors: [] },
      ],
      T,
    );
    expect(await countOpenCarts('dish-1', undefined, T)).toBe(1);
    expect(await countOpenCarts('dish-2', undefined, T)).toBe(1);
    expect(await countOpenCarts('dish-1', 'Spicy', T)).toBe(1);
    expect(await countOpenCarts('dish-1', 'SPICY', T)).toBe(1);
    expect(await countOpenCarts('dish-1', 'Mild', T)).toBe(1);
    expect(await countOpenCarts('dish-1', 'Sweet', T)).toBe(0);
    expect(await countOpenCarts('dish-2', 'Spicy', T)).toBe(0);
  });

  it('keeps flavors and tokens out of the keys and members', async () => {
    await noteOpenCart(TOKEN, [{ dishId: 'dish-1', flavors: ['Spicy'] }], T);
    const keys = [...fake.sets.keys()];
    expect(keys).toContain(DISH_KEY);
    expect(keys.filter((k) => k !== DISH_KEY)).toEqual([
      expect.stringMatching(/^opencarts:flavor:dish-1:[0-9a-f]{64}$/),
    ]);
    expect(keys.join(' ').toLowerCase()).not.toContain('spicy');

    const [member] = [...(fake.sets.get(DISH_KEY)?.keys() ?? [])];
    expect(member).toMatch(/^[0-9a-f]{64}$/);
    expect(member).not.toContain(TOKEN);
  });

  it('salts members per store day, so a cart is not linked across days', async () => {
    // 23:50 in New York on Dec 8, then 00:10 on Dec 9: both inside the 30 minutes.
    await noteOpenCart(TOKEN, [{ dishId: 'dish-1', flavors: [] }], new Date('2026-12-09T04:50Z'));
    await noteOpenCart(TOKEN, [{ dishId: 'dish-1', flavors: [] }], new Date('2026-12-09T05:10Z'));

    expect([...fake.strings.keys()].toSorted()).toEqual([
      'opencarts:salt:2026-12-08',
      'opencarts:salt:2026-12-09',
    ]);
    for (const salt of fake.strings.values()) expect(salt).toMatch(/^[0-9a-f]{64}$/);
    expect(fake.ttls.get('opencarts:salt:2026-12-08')).toBe(2 * 24 * 60 * 60);
    expect(fake.sets.get(DISH_KEY)?.size).toBe(2);
  });

  it('keeps the salt another instance stored first', async () => {
    fake.strings.set('opencarts:salt:2026-12-08', 'a'.repeat(64));
    await noteOpenCart('cart-a', [{ dishId: 'dish-1', flavors: [] }], T);
    await noteOpenCart('cart-a', [{ dishId: 'dish-1', flavors: [] }], later(1));
    expect(fake.strings.get('opencarts:salt:2026-12-08')).toBe('a'.repeat(64));
    expect(fake.sets.get(DISH_KEY)?.size).toBe(1);
  });

  it(`drops carts not seen for ${OPEN_CART_MINUTES} minutes`, async () => {
    await noteOpenCart(TOKEN, [{ dishId: 'dish-1', flavors: ['Spicy'] }], T);
    expect(fake.ttls.get(DISH_KEY)).toBe(OPEN_CART_MINUTES * 60);

    expect(await countOpenCarts('dish-1', undefined, later(29))).toBe(1);
    expect(await countOpenCarts('dish-1', 'Spicy', later(29))).toBe(1);
    expect(await countOpenCarts('dish-1', undefined, later(30))).toBe(0);
    expect(await countOpenCarts('dish-1', 'Spicy', later(30))).toBe(0);
    expect(fake.sets.get(DISH_KEY)?.size).toBe(0);
  });

  it('trims old carts from a set when another cart is noted', async () => {
    await noteOpenCart('cart-a', [{ dishId: 'dish-1', flavors: [] }], T);
    await noteOpenCart('cart-b', [{ dishId: 'dish-1', flavors: [] }], later(31));
    expect(fake.sets.get(DISH_KEY)?.size).toBe(1);
  });

  it(`keeps at most ${OPEN_CART_CAP} carts per set, the most recent ones`, async () => {
    // A full set of carts seen one millisecond apart, then one more.
    const set = new Map<string, number>();
    for (let i = 0; i < OPEN_CART_CAP; i++) set.set(`member-${i}`, T.getTime() + i);
    fake.sets.set(DISH_KEY, set);
    await noteOpenCart(TOKEN, [{ dishId: 'dish-1', flavors: [] }], later(1));

    expect(set.size).toBe(OPEN_CART_CAP);
    expect(set.has('member-0')).toBe(false);
    expect(set.has('member-1')).toBe(true);
    expect(Math.max(...set.values())).toBe(later(1).getTime());
    expect(await countOpenCarts('dish-1', undefined, later(1))).toBe(OPEN_CART_CAP);
  });

  it('does nothing for an empty cart', async () => {
    await noteOpenCart(TOKEN, [], T);
    expect(fake.strings.size).toBe(0);
    expect(fake.sets.size).toBe(0);
    expect(waitUntilReady).not.toHaveBeenCalled();
  });
});

describe('when Redis fails', () => {
  it('answers null for a count', async () => {
    fake.state.failing = true;
    expect(await countOpenCarts('dish-1', undefined, T)).toBeNull();
    expect(await countOpenCarts('dish-1', 'Spicy', T)).toBeNull();
  });

  it('answers null when the connection never opens', async () => {
    waitUntilReady.mockRejectedValue(new Error('Redis is not ready'));
    expect(await countOpenCarts('dish-1', undefined, T)).toBeNull();
  });

  it('notes nothing and does not throw, without logging the token', async () => {
    fake.state.failing = true;
    await expect(
      noteOpenCart(TOKEN, [{ dishId: 'dish-1', flavors: ['Spicy'] }], T),
    ).resolves.toBeUndefined();
    expect(fake.sets.size).toBe(0);
    expect(warn).toHaveBeenCalledOnce();
    expect(
      JSON.stringify(warn.mock.calls, (_, v: unknown) => (v instanceof Error ? v.message : v)),
    ).not.toContain(TOKEN);
  });

  it('notes nothing when the connection never opens', async () => {
    waitUntilReady.mockRejectedValue(new Error('Redis is not ready'));
    await expect(
      noteOpenCart(TOKEN, [{ dishId: 'dish-1', flavors: [] }], T),
    ).resolves.toBeUndefined();
    expect(fake.sets.size).toBe(0);
  });
});
