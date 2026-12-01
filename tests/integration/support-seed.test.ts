import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { runAsSystem } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import {
  CASE_NUMBERS,
  clearSupportFixtures,
  HANA_EXPIRED_CREDIT,
  JORDAN,
  resetSupportFixtures,
  type SupportPeople,
} from '../../prisma/seeding/support';
import { clearSupportRows } from '../../prisma/seeding/support-clear';
import { asBrowser, nextHeaders } from './support/browser';
import { openAllDay, restoreHours } from './support/checkout';
import { approvedPartner, customerAccount, readyOrder } from './support/dispatch';
import { staffMember } from './support/staff';

/*
 * `npm run seed:support` (Q10.1): the table's cases in their states and clocks relative to T,
 * rerunnable, Jordan's and Diego's flags, the credits, and the partner seed's clearing.
 */

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const { getCasePage } = await import('@/server/modules/support/case-page');
const repo = await import('@/server/modules/support/repo');

const MINUTE = 60_000;
let migrator: PrismaClient;
let people: SupportPeople;
const at = new Date(Math.floor(Date.now() / MINUTE) * MINUTE);

const reset = () =>
  migrator.$transaction((tx) => resetSupportFixtures(tx, people, at), { timeout: 120_000 });

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  await openAllDay(migrator);
  const morgan = await migrator.user.create({
    data: {
      id: uuid(),
      name: 'Morgan Diaz',
      email: 'seed.support@foodz.test',
      emailVerified: true,
      role: 'support',
    },
    select: { id: true },
  });
  people = {
    luis: (await approvedPartner(migrator, 'Luis Moreno')).partnerId,
    diego: (await approvedPartner(migrator, 'Diego Alvarez')).partnerId,
    grace: (await approvedPartner(migrator, 'Grace Okafor')).partnerId,
    morgan: morgan.id,
    dana: null,
  };
}, 240_000);

afterAll(async () => {
  await migrator.$transaction((tx) => clearSupportFixtures(tx, null), { timeout: 120_000 });
  await restoreHours(migrator);
  await migrator.$disconnect();
});

describe('seed:support (Q10.1)', () => {
  it('writes the cases in their states and open-time clocks, and runs again cleanly', async () => {
    expect(await reset()).toBe(11);
    expect(await reset()).toBe(11);
    const cases = await migrator.supportCase.findMany({
      where: { number: { in: CASE_NUMBERS } },
      select: { number: true, status: true, dueAt: true, kind: true },
      orderBy: { number: 'asc' },
    });
    expect(cases.map((row) => [Number(row.number), row.status])).toEqual([
      [501, 'SENT'],
      [502, 'SENT'],
      [503, 'IN_REVIEW'],
      [504, 'NEEDS_INFO'],
      [505, 'SENT'],
      [506, 'SENT'],
      [507, 'SENT'],
      [510, 'APPROVED'],
      [511, 'REJECTED'],
      [520, 'UPHELD'],
      [521, 'UPHELD'],
    ]);
    const dueIn = (number: number) => {
      const due = cases.find((row) => Number(row.number) === number)?.dueAt;
      return due ? (due.getTime() - at.getTime()) / MINUTE : null;
    };
    expect([501, 502, 503, 504, 505, 506, 507].map(dueIn)).toEqual([
      5,
      -12,
      18,
      null,
      100,
      115,
      460,
    ]);
    const sequence = await migrator.$queryRaw<{ last_value: bigint; is_called: boolean }[]>`
      SELECT last_value, is_called FROM support_case_number_seq`;
    const highest = await migrator.supportCase.aggregate({ _max: { number: true } });
    const next = (highest._max.number ?? 0n) > 521n ? highest._max.number! + 1n : 522n;
    expect(sequence[0]).toEqual({ last_value: next, is_called: false });
    const held = await migrator.supportCaseStaff.findFirstOrThrow({
      where: { supportCase: { number: 503 } },
      select: { holderId: true },
    });
    expect(held.holderId).toBe(people.morgan);
  }, 120_000);

  it("gives Jordan three requests in 30 days, Diego two upheld reports, and the story's figures", async () => {
    const jordan = await migrator.user.findUniqueOrThrow({
      where: { email: JORDAN.email },
      select: { id: true },
    });
    const flags = await runAsSystem('seed check', (ctx) =>
      repo.customerFlagStats(ctx, [jordan.id]),
    );
    expect(flags[0]?.requests_30d).toBe(3);
    const courier = await runAsSystem('seed check', (ctx) =>
      repo.courierFlagStats(ctx, [people.diego]),
    );
    expect(courier[0]?.upheld_30d).toBe(2);
    const totals = await migrator.order.findMany({
      where: { number: { in: ['S3001', 'S3002', 'S3004', 'S3020'] } },
      select: { number: true, totalCents: true },
      orderBy: { number: 'asc' },
    });
    expect(totals.map((row) => row.totalCents)).toEqual([4113, 2617, 2402, 4354]);
    const credit = await migrator.coupon.findFirstOrThrow({
      where: { refundCase: { number: 510 } },
      select: { value: true, ownerUserId: true, isStoreCredit: true },
    });
    expect(credit).toEqual({ value: 1390, ownerUserId: jordan.id, isStoreCredit: true });
    const expired = await migrator.coupon.findUniqueOrThrow({
      where: { code: HANA_EXPIRED_CREDIT },
      select: { endsAt: true },
    });
    expect(expired.endsAt!.getTime()).toBeLessThanOrEqual(at.getTime());
    expect(at.getTime() - expired.endsAt!.getTime()).toBeLessThan(24 * 60 * MINUTE);
    const ledger = await migrator.$queryRaw<{ entries: number }[]>`
      SELECT count(*)::int AS entries FROM partner_earnings e JOIN deliveries d ON d.id = e.delivery_id
      JOIN orders o ON o.id = d.order_id WHERE o.number = 'S3001'`;
    expect(ledger[0]!.entries).toBeGreaterThan(0);
  });

  it("clears a courier's cases before the partner seed deletes him, and the seed puts them back", async () => {
    await migrator.$transaction((tx) => clearSupportRows(tx, { partnerIds: [people.diego] }));
    const left = await migrator.supportCase.findMany({
      where: { number: { in: CASE_NUMBERS } },
      select: { number: true },
    });
    expect(left.map((row) => Number(row.number)).toSorted((a, b) => a - b)).toEqual([
      501, 502, 503, 504, 505, 507, 510, 511,
    ]);
    expect(await migrator.partnerWarning.count({ where: { partnerId: people.diego } })).toBe(0);
    expect(await reset()).toBe(11);
    expect(await migrator.partnerWarning.count({ where: { partnerId: people.diego } })).toBe(2);
  }, 120_000);

  it('runs again after a ban was made from one of its reports (F11)', async () => {
    await reset();
    // A QA pass or an e2e run bans Diego from report 506: the ban keeps its case (RESTRICT).
    const [diego] = await migrator.$queryRaw<{ userId: string; caseId: string }[]>`
      SELECT p.user_id::text AS "userId", c.id::text AS "caseId"
      FROM delivery_partners p, support_cases c
      WHERE p.id = ${people.diego}::uuid AND c.number = 506`;
    await migrator.$executeRaw`
      INSERT INTO user_bans (id, user_id, state, banned_by_name, banned_by_role, source,
                             source_case_id, idempotency_key, starts_at, started_how, created_at)
      VALUES (gen_random_uuid(), ${diego!.userId}::uuid, 'ACTIVE', 'Morgan Diaz', 'support', 'case',
              ${diego!.caseId}::uuid, gen_random_uuid(), now(), 'now', now())`;
    await migrator.$executeRaw`UPDATE users SET banned = true WHERE id = ${diego!.userId}::uuid`;

    await reset();
    expect(await migrator.supportCase.count({ where: { number: 506 } })).toBe(1);
    const after = await migrator.$queryRaw<{ bans: bigint; banned: boolean }[]>`
      SELECT (SELECT count(*) FROM user_bans WHERE user_id = ${diego!.userId}::uuid)::bigint AS bans,
             (SELECT banned FROM users WHERE id = ${diego!.userId}::uuid) AS banned`;
    expect(after).toEqual([{ bans: 0n, banned: false }]);
  });

  it('runs again while a fixture courier still holds another order, and leaves that order alone', async () => {
    // A partner e2e run that stopped mid-delivery: Luis still holds a board order.
    const customer = await customerAccount(migrator, 'Riya Patel');
    const order = await readyOrder(migrator, customer.userId);
    const held = await migrator.delivery.create({
      data: {
        orderId: order.id,
        status: 'PICKED_UP',
        partnerId: people.luis,
        assignedAt: new Date(at.getTime() - 20 * MINUTE),
        pickedUpAt: new Date(at.getTime() - 5 * MINUTE),
      },
      select: { id: true },
    });
    try {
      expect(await reset()).toBe(11);
      // That order belongs to the board or the partner suite, which put it back themselves.
      expect(
        await migrator.delivery.findUniqueOrThrow({
          where: { id: held.id },
          select: { status: true, partnerId: true, endedAt: true },
        }),
      ).toEqual({ status: 'PICKED_UP', partnerId: people.luis, endedAt: null });
      // The fixture deliveries are written as ended by their courier, with his entries.
      const rows = await migrator.$queryRaw<{ status: string; byHolder: boolean; fees: number }[]>`
        SELECT d.status::text AS status, d.ended_partner_id = d.partner_id AS "byHolder",
          (SELECT count(*)::int FROM partner_earnings e
            WHERE e.delivery_id = d.id AND e.type = 'DELIVERY_FEE') AS fees
        FROM deliveries d JOIN orders o ON o.id = d.order_id WHERE o.number LIKE 'S30%'`;
      expect(rows.length).toBeGreaterThan(0);
      expect(
        rows.every((row) => row.status === 'DELIVERED' && row.byHolder && row.fees === 1),
      ).toBe(true);
    } finally {
      await migrator.delivery.delete({ where: { id: held.id } });
      await migrator.order.delete({ where: { id: order.id } });
    }
  }, 120_000);

  it("shows the case page with her 90 days, her flags and the courier's month (U11, A81)", async () => {
    const noor = await staffMember(migrator, 'support', { name: 'Noor Rahman' });
    const caseOf = async (number: number) =>
      (await migrator.supportCase.findFirstOrThrow({ where: { number }, select: { id: true } })).id;
    const ids = {
      c503: await caseOf(503),
      c506: await caseOf(506),
      c510: await caseOf(510),
      c511: await caseOf(511),
    };
    const page = await asBrowser(noor.browser, () => getCasePage(noor.actor, { caseId: ids.c503 }));
    if (!('customer' in page) || !page.customer) throw new Error('the case page has no customer');
    expect(page.customer).toMatchObject({ requests30d: 3, requests90d: 3, orders90d: 3 });
    // The flag lists its requests oldest first, this one last (design 3.13).
    expect(page.customer.flags).toContainEqual({
      kind: 'frequent-requests',
      words: '3 requests in 30 days',
      cases: [
        { caseId: ids.c510, day: expect.any(String), outcome: 'approved, $13.90 credit' },
        { caseId: ids.c511, day: expect.any(String), outcome: 'not approved' },
        { caseId: null, day: expect.any(String), outcome: 'this one' },
      ],
    });
    expect(page.customer.earlier.map((row) => [row.number, row.outcomeWords])).toEqual([
      [511, 'Rejected'],
      [510, 'Approved · $13.90 as credit'],
    ]);
    // The order's courier sits beside a refund too (S3020 was Diego's).
    expect(page.courier?.partnerId).toBe(people.diego);
    expect(Array.isArray(page.timeline)).toBe(true);

    const report = await asBrowser(noor.browser, () =>
      getCasePage(noor.actor, { caseId: ids.c506 }),
    );
    if (!('courier' in report)) throw new Error('the case page has no courier panel');
    expect(report.courier).toMatchObject({
      partnerId: people.diego,
      name: 'Diego Alvarez',
      open: 1,
      flagged: false,
      suspended: false,
    });
    expect(report.courier?.upheld30d.map((row) => row.category)).toEqual(['RUDE', 'LATE']);
    expect(report.courier?.warnings30d).toHaveLength(2);
    expect(report.courier?.deliveries30d).toBeGreaterThanOrEqual(6);
  }, 120_000);
});
