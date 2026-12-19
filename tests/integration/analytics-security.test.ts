import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { UserActor } from '@/server/auth/session';
import { db } from '@/server/db/client';
import { runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { analyticsRead } from '@/server/modules/analytics/service';
import { customer, noonDaysAgo, order, staffActor } from './support/analytics';

/*
 * F16 security review (docs M1, L1, L2, L4): the read timeout, the first-order function's
 * callers, the demo admin's scope across every read and file, the view's row-level security
 * and the CSV formula guard on the campaign and dish files.
 */

let migrator: PrismaClient;

const admin = staffActor('admin');
const demoAdmin = staffActor('admin', true);
const editor = staffActor('content_editor');
const kitchen = staffActor('kitchen');

beforeAll(() => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
});

afterAll(async () => {
  await migrator.$disconnect();
});

const customerActor = (userId: string): UserActor => ({
  kind: 'user',
  userId,
  role: 'customer',
  isDemo: false,
});

describe('read timeout (M1)', () => {
  it('cancels a read that runs past 5 s and says it took too long', async () => {
    const started = performance.now();
    await expect(
      analyticsRead((ctx) => db(ctx).$queryRaw`SELECT pg_sleep(10)`),
    ).rejects.toMatchObject({ code: 'READ_TOO_SLOW', status: 503 });
    expect(performance.now() - started).toBeLessThan(9000);
  }, 20_000);
});

/** `app_ordered_before` for a real customer, asked as `actor` (null: not answered). */
const ask = (actor: UserActor | { kind: 'system'; reason: string }, target: string) =>
  runAs(actor, async (ctx) => {
    const rows = await db(ctx).$queryRaw<{ before: boolean | null }[]>`
      SELECT app_ordered_before(${target}::uuid, gen_random_uuid(), now()::timestamp(3)) AS before`;
    return rows[0]?.before ?? null;
  });

describe('app_ordered_before (L1)', () => {
  it('answers the platform, real admins and support, and the demo admin for demo people only', async () => {
    const real = await customer(migrator, 'Before Real');
    const sample = await customer(migrator, 'Before Sample', { sample: true });
    const at = await noonDaysAgo(migrator, 220);
    await order(migrator, { userId: real, at, doorMinutes: 30 });
    await order(migrator, { userId: sample, at, doorMinutes: 30 });

    expect(await ask({ kind: 'system', reason: 'test' }, real)).toBe(true);
    expect(await ask(admin, real)).toBe(true);
    expect(await ask(staffActor('support'), real)).toBe(true);
    expect(await ask(demoAdmin, sample)).toBe(true);

    expect(await ask(demoAdmin, real)).toBeNull();
    expect(await ask(editor, real)).toBeNull();
    expect(await ask(kitchen, real)).toBeNull();
    expect(await ask(customerActor(real), real)).toBeNull();
  });
});
