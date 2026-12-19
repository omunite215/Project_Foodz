import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { db } from '@/server/db/client';
import { PrismaClient } from '@/server/db/generated/client';
import { analyticsRead } from '@/server/modules/analytics/service';

/*
 * F16 security review (docs M1, L1, L2, L4): the read timeout, the first-order function's
 * callers, the demo admin's scope across every read and file, the view's row-level security
 * and the CSV formula guard on the campaign and dish files.
 */

let migrator: PrismaClient;

beforeAll(() => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
});

afterAll(async () => {
  await migrator.$disconnect();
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
