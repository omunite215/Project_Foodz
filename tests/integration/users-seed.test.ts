import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import { cardFingerprintHash } from '@/server/security/card-fingerprint';
import {
  resetUserFixtures,
  SHARED_SAMPLE_FINGERPRINT,
  type UserFixturePeople,
  USER_FIXTURES,
} from '../../prisma/seeding/users';
import { nextHeaders } from './support/browser';
import { approvedPartner, readyOrder } from './support/dispatch';

/*
 * `npm run seed:users` (contract §22): the fixtures relative to T, rerunnable, with Sam's and
 * Nora's records matching the library's columns, Nora's cash to hand in, the shared card and
 * phone, Robin as an active admin and Theo's 15-minute ban.
 */

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);

const { fingerprintHash } = await import('@/server/modules/users/fingerprints');

const MINUTE = 60_000;
let migrator: PrismaClient;
let people: UserFixturePeople;
const at = new Date(Math.floor(Date.now() / MINUTE) * MINUTE);

const reset = () =>
  migrator.$transaction((tx) => resetUserFixtures(tx, people, at), { timeout: 120_000 });

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  const staff = async (name: string, role: string) =>
    migrator.user.create({
      data: { id: uuid(), name, email: `${uuid()}@foodz.test`, emailVerified: true, role },
      select: { id: true, name: true },
    });
  const admin = await staff('Foodz Admin', 'admin');
  const morgan = await staff('Morgan Diaz', 'support');
  const sam = await migrator.user.create({
    data: {
      id: uuid(),
      name: 'Sam Rivera',
      email: `sam-${uuid()}@foodz.test`,
      emailVerified: true,
    },
    select: { id: true },
  });
  const nora = await approvedPartner(migrator, 'Nora Quinn');
  const grace = await approvedPartner(migrator, 'Grace Okafor');
  const luis = await approvedPartner(migrator, 'Luis Moreno');
  people = {
    admin,
    morgan,
    sam: sam.id,
    nora: { userId: nora.userId, partnerId: nora.partnerId },
    grace: grace.partnerId,
    luis: luis.partnerId,
    robinTwoFactor: { secret: 'sealed-secret', backupCodes: 'sealed-codes' },
    sharedFingerprintHash: cardFingerprintHash(SHARED_SAMPLE_FINGERPRINT),
    samplePasswordHash: 'sample-password-hash',
  };
});

afterAll(async () => {
  await migrator.$disconnect();
});

describe('seed:users (§22)', () => {
  it('writes the fixtures, and a rerun gives the same rows', async () => {
    const first = await reset();
    const second = await reset();
    expect(second.mila).toBe(first.mila);

    const bans = await migrator.userBan.findMany({
      where: { userId: { in: [people.sam, people.nora.userId, second.theo] } },
      select: { userId: true, state: true, bannedByName: true, endsAt: true, staffNote: true },
    });
    expect(bans).toHaveLength(3);
    expect(bans.find((b) => b.userId === people.sam)).toMatchObject({
      state: 'ACTIVE',
      bannedByName: 'Foodz Admin',
      endsAt: null,
      staffNote: 'Five accounts, same card (test).',
    });
    expect(bans.find((b) => b.userId === second.theo)).toMatchObject({
      bannedByName: 'Morgan Diaz',
      endsAt: new Date(at.getTime() + 15 * MINUTE),
    });
    const mirror = await migrator.user.findMany({
      where: { id: { in: [people.sam, people.nora.userId, second.theo] } },
      select: { banned: true },
    });
    expect(mirror.every((row) => row.banned)).toBe(true);

    // Nora holds $36.40 in cash from the day before her ban.
    const ledger = await migrator.$queryRaw<{ holding: number }[]>`
      SELECT holding_cents::int AS holding FROM partner_ledgers WHERE partner_id = ${people.nora.partnerId}::uuid`;
    expect(ledger[0]?.holding).toBe(3640);

    // Mila: six delivered orders, $8.00 credit, two favorites, two ratings.
    expect(
      await migrator.order.count({ where: { userId: second.mila, status: 'DELIVERED' } }),
    ).toBe(6);
    expect(await migrator.favorite.count({ where: { userId: second.mila } })).toBe(2);
    expect(
      await migrator.coupon.findFirstOrThrow({
        where: { ownerUserId: second.mila, isStoreCredit: true },
        select: { value: true },
      }),
    ).toEqual({ value: 800 });

    // Sam and Ezra share the phone and the card; the hash is the app's keyed one (T15).
    expect(fingerprintHash(SHARED_SAMPLE_FINGERPRINT)).toBe(
      cardFingerprintHash(SHARED_SAMPLE_FINGERPRINT),
    );
    const shared = await migrator.paymentFingerprint.count({
      where: { fingerprintHash: fingerprintHash(SHARED_SAMPLE_FINGERPRINT) },
    });
    expect(shared).toBe(2);
    const ezra = await migrator.user.findUniqueOrThrow({
      where: { email: USER_FIXTURES.ezra.email },
      select: { phone: true },
    });
    expect(ezra.phone).toBe('+16175550188');

    // Robin is an admin with two-factor on, so the last-admin rule counts him.
    const robin = await migrator.user.findUniqueOrThrow({
      where: { email: USER_FIXTURES.robin.email },
      select: { role: true, twoFactorEnabled: true },
    });
    expect(robin).toEqual({ role: 'admin', twoFactorEnabled: true });

    // Acceptance signs in as Mila, Theo and Ezra with the sample customers' password.
    const credentials = await migrator.account.findMany({
      where: { userId: { in: [second.mila, second.theo, second.ezra] }, providerId: 'credential' },
      select: { password: true },
    });
    expect(credentials).toHaveLength(3);
    expect(credentials.every((row) => row.password === 'sample-password-hash')).toBe(true);
  });

  it("resets the fixture accounts' two-factor on every run (Round 2)", async () => {
    await reset();
    const ezra = await migrator.user.findUniqueOrThrow({
      where: { email: USER_FIXTURES.ezra.email },
      select: { id: true },
    });
    const robin = await migrator.user.findUniqueOrThrow({
      where: { email: USER_FIXTURES.robin.email },
      select: { id: true },
    });
    // Someone set up two-factor on Ezra with a key nobody keeps, and changed Robin's.
    await migrator.twoFactor.create({
      data: {
        id: uuid(),
        userId: ezra.id,
        secret: 'unknown',
        backupCodes: 'unknown',
        verified: true,
      },
    });
    await migrator.user.update({ where: { id: ezra.id }, data: { twoFactorEnabled: true } });
    await migrator.twoFactor.updateMany({
      where: { userId: robin.id },
      data: { secret: 'changed', backupCodes: 'changed' },
    });

    await reset();
    expect(
      await migrator.user.findUniqueOrThrow({
        where: { id: ezra.id },
        select: { twoFactorEnabled: true },
      }),
    ).toEqual({ twoFactorEnabled: false });
    expect(await migrator.twoFactor.count({ where: { userId: ezra.id } })).toBe(0);
    expect(
      await migrator.twoFactor.findMany({
        where: { userId: robin.id },
        select: { secret: true, backupCodes: true },
      }),
    ).toEqual([{ secret: 'sealed-secret', backupCodes: 'sealed-codes' }]);
  });

  it('reseeds while a fixture courier still holds an order, and leaves that order alone (Round 2)', async () => {
    const priya = await migrator.user.create({
      data: {
        id: uuid(),
        name: 'Priya Shah',
        email: `priya-${uuid()}@foodz.test`,
        emailVerified: true,
      },
      select: { id: true },
    });
    const held = await readyOrder(migrator, priya.id);
    await migrator.order.update({ where: { id: held.id }, data: { status: 'PICKED_UP' } });
    const delivery = await migrator.delivery.create({
      data: {
        orderId: held.id,
        partnerId: people.luis,
        status: 'PICKED_UP',
        partnerFeeCents: 764,
        assignedAt: new Date(),
        pickedUpAt: new Date(),
      },
      select: { id: true },
    });

    await reset();
    expect(
      await migrator.delivery.findUniqueOrThrow({
        where: { id: delivery.id },
        select: { status: true, partnerId: true },
      }),
    ).toEqual({ status: 'PICKED_UP', partnerId: people.luis });
    // His fixture deliveries were written ended, by him, with his entries.
    const fixture = await migrator.delivery.findFirstOrThrow({
      where: { order: { number: 'S4001' } },
      select: { status: true, partnerId: true, endedPartnerId: true },
    });
    expect(fixture).toEqual({
      status: 'DELIVERED',
      partnerId: people.luis,
      endedPartnerId: people.luis,
    });
    expect(
      await migrator.partnerEarning.count({
        where: { delivery: { order: { number: 'S4001' } } },
      }),
    ).toBeGreaterThan(0);
    await migrator.delivery.update({ where: { id: delivery.id }, data: { status: 'DELIVERED' } });
  });
});
