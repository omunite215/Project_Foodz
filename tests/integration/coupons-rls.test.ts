import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Role } from '@/server/auth/roles';
import { db } from '@/server/db/client';
import { type Actor, runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';

/*
 * Row-level security on coupons (F3, story B7): a personal or store-credit code is visible only
 * to its owner and to staff who may handle it, so the database itself answers "not found" to
 * everyone else. Public codes stay readable by every visitor.
 */

let migrator: PrismaClient;
const TAG = crypto.randomUUID().slice(0, 6).toUpperCase();
const PUBLIC = `PUBLIC-${TAG}`;
const REAL_CREDIT = `CREDIT-${TAG}-REAL`;
const SAMPLE_CREDIT = `CREDIT-${TAG}-SAMPLE`;
const owner = uuid();
const sampleOwner = uuid();
const stranger = uuid();

const as = (userId: string, role: Role = 'customer', isDemo = false): Actor => ({
  kind: 'user',
  userId,
  role,
  isDemo,
});

const visibleCodes = (actor: Actor) =>
  runAs(actor, async (ctx) =>
    (
      await db(ctx).coupon.findMany({
        where: { code: { in: [PUBLIC, REAL_CREDIT, SAMPLE_CREDIT] } },
        select: { code: true },
        orderBy: { code: 'asc' },
      })
    ).map((row) => row.code),
  );

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.user.createMany({
    data: [
      { id: owner, name: 'Owner', email: `owner-${owner}@test.dev` },
      { id: sampleOwner, name: 'Sample', email: `sample-${sampleOwner}@test.dev`, isSample: true },
      { id: stranger, name: 'Stranger', email: `stranger-${stranger}@test.dev` },
    ],
  });
  await migrator.coupon.createMany({
    data: [
      { code: PUBLIC, type: 'PERCENT', value: 10 },
      { code: REAL_CREDIT, type: 'FIXED', value: 800, ownerUserId: owner, isStoreCredit: true },
      {
        code: SAMPLE_CREDIT,
        type: 'FIXED',
        value: 500,
        ownerUserId: sampleOwner,
        isStoreCredit: true,
      },
    ],
  });
});

afterAll(async () => {
  await migrator.coupon.deleteMany({
    where: { code: { in: [PUBLIC, REAL_CREDIT, SAMPLE_CREDIT] } },
  });
  await migrator.$disconnect();
});

describe('reading coupons', () => {
  it('shows public codes to everyone and a personal code only to its owner', async () => {
    expect(await visibleCodes({ kind: 'anonymous' })).toEqual([PUBLIC]);
    expect(await visibleCodes(as(stranger))).toEqual([PUBLIC]);
    expect(await visibleCodes(as(owner))).toEqual([REAL_CREDIT, PUBLIC].toSorted());
    // Kitchen and content staff have no business with store credit.
    expect(await visibleCodes(as(uuid(), 'kitchen'))).toEqual([PUBLIC]);
    expect(await visibleCodes(as(uuid(), 'content_editor'))).toEqual([PUBLIC]);
  });

  it('shows every code to support, admin and background jobs, but hides real people’s from demo staff', async () => {
    const all = [REAL_CREDIT, SAMPLE_CREDIT, PUBLIC].toSorted();
    expect(await visibleCodes(as(uuid(), 'support'))).toEqual(all);
    expect(await visibleCodes(as(uuid(), 'admin'))).toEqual(all);
    expect(await visibleCodes({ kind: 'system', reason: 'test' })).toEqual(all);
    expect(await visibleCodes(as(uuid(), 'admin', true))).toEqual(
      [SAMPLE_CREDIT, PUBLIC].toSorted(),
    );
  });

  it('cannot be got round by looking the code up directly', async () => {
    const found = await runAs(as(stranger), (ctx) =>
      db(ctx).coupon.findUnique({ where: { code: REAL_CREDIT }, select: { value: true } }),
    );
    expect(found).toBeNull();
  });
});

const issue = (actor: Actor) =>
  runAs(actor, (ctx) =>
    db(ctx).coupon.create({
      data: { code: `ISSUED-${TAG}-${uuid().slice(-6).toUpperCase()}`, type: 'FIXED', value: 100 },
      select: { code: true },
    }),
  );

const DENIED = /permission denied|row-level security/;

describe('changing coupons', () => {
  // F12 (§21.2): codes are issued and changed only by the database functions; the app role
  // itself writes nothing but the use count, and only as the platform.
  it('lets no one issue a code through the app role, not even admin, support or jobs', async () => {
    for (const actor of [
      as(stranger),
      { kind: 'anonymous' } as const,
      as(uuid(), 'admin', true),
      as(uuid(), 'support'),
      as(uuid(), 'admin'),
      { kind: 'system', reason: 'test' } as const,
    ]) {
      await expect(issue(actor)).rejects.toThrow(DENIED);
    }
  });

  it('never lets a customer change or delete someone else’s personal code', async () => {
    await expect(
      runAs(as(stranger), (ctx) =>
        db(ctx).coupon.updateMany({ where: { code: REAL_CREDIT }, data: { value: 99_999 } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      runAs(as(stranger), (ctx) =>
        db(ctx).coupon.deleteMany({ where: { code: { in: [PUBLIC, REAL_CREDIT] } } }),
      ),
    ).rejects.toThrow(DENIED);
    // A customer can't change a public code, claim it, or raise their own store credit.
    const before = await migrator.coupon.findUniqueOrThrow({
      where: { code: PUBLIC },
      select: { value: true, ownerUserId: true },
    });
    await expect(
      runAs(as(stranger), (ctx) =>
        db(ctx).coupon.updateMany({
          where: { code: PUBLIC },
          data: { value: 99_999, ownerUserId: stranger },
        }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      runAs(as(owner), (ctx) =>
        db(ctx).coupon.updateMany({ where: { code: REAL_CREDIT }, data: { value: 99_999 } }),
      ),
    ).rejects.toThrow(DENIED);
    // The use count is the one column the app role writes, and only as the platform.
    const counted = await runAs(as(owner), (ctx) =>
      db(ctx).coupon.updateMany({ where: { code: REAL_CREDIT }, data: { usedCount: 5 } }),
    );
    expect(counted.count).toBe(0);
    expect(
      await migrator.coupon.findUniqueOrThrow({
        where: { code: PUBLIC },
        select: { value: true, ownerUserId: true },
      }),
    ).toEqual(before);
    expect(
      await migrator.coupon.findUniqueOrThrow({
        where: { code: REAL_CREDIT },
        select: { value: true },
      }),
    ).toEqual({ value: 800 });
  });

  it('never lets support, an admin or demo staff switch a code directly (A118.2)', async () => {
    for (const actor of [as(uuid(), 'support'), as(uuid(), 'admin'), as(uuid(), 'admin', true)]) {
      await expect(
        runAs(actor, (ctx) =>
          db(ctx).coupon.updateMany({ where: { code: PUBLIC }, data: { isActive: false } }),
        ),
      ).rejects.toThrow(DENIED);
    }
  });

  it('never lets store credit exist without an owner, so it can never read as public', async () => {
    await expect(
      migrator.coupon.create({
        data: { code: `CREDIT-${TAG}-NOBODY`, type: 'FIXED', value: 500, isStoreCredit: true },
      }),
    ).rejects.toThrow(/coupons_store_credit_owner/);
  });

  it('keeps codes in the form the cart looks them up in', async () => {
    await expect(
      migrator.coupon.create({ data: { code: 'lower-case', type: 'FIXED', value: 500 } }),
    ).rejects.toThrow(/coupons_code_format/);
    await expect(
      migrator.coupon.create({ data: { code: 'HAS SPACE', type: 'FIXED', value: 500 } }),
    ).rejects.toThrow(/coupons_code_format/);
  });
});
