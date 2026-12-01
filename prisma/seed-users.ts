// Puts F11's fixtures back (`npm run seed:users`, contract §22): Mila's orders, credit and ratings;
// Theo, Ezra and Robin; Sam's and Nora's ban records with Nora's cash to hand in; Theo's 15-minute
// ban from now. T is now, or `--at=2026-11-20T20:45:00-05:00`. Local and CI databases only; runs as
// the migrator role after the seed (with SEED_SAMPLE_ACCOUNTS=1) and `seed:partners`.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { symmetricEncrypt } from 'better-auth/crypto';
import { PrismaClient } from '../server/db/generated/client';
import { cardFingerprintHash } from '../server/security/card-fingerprint';
import { sampleAccountsRefusal, staffTotpSecret } from './seeding';
import { partnerFixtureId } from './seeding/partners';
import { resetUserFixtures, SHARED_SAMPLE_FINGERPRINT, USER_FIXTURES } from './seeding/users';

async function main() {
  const databaseUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!databaseUrl) throw new Error('DATABASE_MIGRATOR_URL must be set. See .env.example.');
  const refusal = sampleAccountsRefusal(databaseUrl, process.env);
  if (refusal) throw new Error(`The users fixtures are local and CI only, but ${refusal}.`);
  const authSecret = process.env.BETTER_AUTH_SECRET ?? '';
  if (authSecret.length < 32) throw new Error('BETTER_AUTH_SECRET must be set. See .env.example.');
  const atArgument = process.argv.find((value) => value.startsWith('--at='))?.slice(5);
  const at = atArgument ? new Date(atArgument) : new Date();
  if (Number.isNaN(at.getTime())) throw new Error('--at must be an ISO date and time.');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const people = await prisma.user.findMany({
      where: {
        email: {
          in: [
            process.env.SEED_ADMIN_EMAIL ?? 'admin@foodz.example',
            'support@foodz.example',
            'suspended.customer@foodz.example',
          ],
        },
      },
      select: { id: true, email: true, name: true, role: true },
    });
    const admin =
      people.find((person) => person.role === 'admin') ??
      (await prisma.user.findFirst({
        where: { role: 'admin', isDemo: false },
        orderBy: { createdAt: 'asc' },
        select: { id: true, email: true, name: true, role: true },
      }));
    const morgan = people.find((person) => person.email === 'support@foodz.example');
    const sam = people.find((person) => person.email === 'suspended.customer@foodz.example');
    if (!admin || !morgan || !sam) {
      throw new Error('Run the seed with SEED_SAMPLE_ACCOUNTS=1 first (it adds Morgan and Sam).');
    }
    const noraPartner = await prisma.deliveryPartner.findUnique({
      where: { id: partnerFixtureId('nora') },
      select: { id: true, userId: true },
    });
    const grace = partnerFixtureId('grace');
    const luis = partnerFixtureId('luis');
    const partners = await prisma.deliveryPartner.count({ where: { id: { in: [grace, luis] } } });
    if (!noraPartner || partners < 2) throw new Error('Run `npm run seed:partners` first.');

    // The same authenticator on every run for the same secret, like the other sample staff.
    const context = await betterAuth({
      baseURL: 'http://localhost',
      secret: authSecret,
      database: prismaAdapter(prisma, { provider: 'postgresql' }),
    }).$context;
    const encrypt = (data: string) => symmetricEncrypt({ key: context.secretConfig, data });
    const robinTwoFactor = {
      secret: await encrypt(staffTotpSecret(authSecret, USER_FIXTURES.robin.email)),
      backupCodes: await encrypt(JSON.stringify([])),
    };

    // The sample customers' password, as the main seed set it on a sample customer this run.
    const sample = await prisma.account.findFirst({
      where: { providerId: 'credential', user: { email: 'second.customer@foodz.example' } },
      select: { password: true },
    });

    const written = await prisma.$transaction(
      (tx) =>
        resetUserFixtures(
          tx,
          {
            admin: { id: admin.id, name: admin.name },
            morgan: { id: morgan.id, name: morgan.name },
            sam: sam.id,
            nora: { userId: noraPartner.userId, partnerId: noraPartner.id },
            grace,
            luis,
            robinTwoFactor,
            sharedFingerprintHash: cardFingerprintHash(SHARED_SAMPLE_FINGERPRINT),
            samplePasswordHash: sample?.password ?? null,
          },
          at,
        ),
      { timeout: 120_000 },
    );
    // Theo's sleeper: the ban-sweep ends it within its period if no event reaches the jobs.
    console.warn(
      `Users fixtures written for T = ${at.toISOString()}; Theo's ban ends ${written.theoEndsAt.toISOString()}.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
