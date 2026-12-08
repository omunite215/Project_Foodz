// Puts F12.5's fixtures back (`npm run seed:menu-admin`, contract §19): Mango Sticky Rice hidden
// and sold out, Copy of Kimchi as Robin Ellis's draft, S4301 to S4303, Naengmyeon sold out since
// the Monday before T, and two favorites. T is now, or `--at=2026-12-11T16:00:00-05:00`. Local and
// CI databases only; runs as the migrator role after the seed, `seed:users` and `seed:support`.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { symmetricEncrypt } from 'better-auth/crypto';
import Redis from 'ioredis';
import { PrismaClient } from '../server/db/generated/client';
import { sampleAccountsRefusal, staffTotpSecret } from './seeding';
import { HANA } from './seeding/earnings';
import { ensureRobinEllis, resetMenuAdminFixtures, ROBIN_ELLIS } from './seeding/menu-admin';
import { JORDAN } from './seeding/support';
import { USER_FIXTURES } from './seeding/users';

const MISSING = 'Run seed:users and seed:support first.';

async function main() {
  const databaseUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!databaseUrl) throw new Error('DATABASE_MIGRATOR_URL must be set. See .env.example.');
  const refusal = sampleAccountsRefusal(databaseUrl, process.env);
  if (refusal) throw new Error(`The menu admin fixtures are local and CI only, but ${refusal}.`);
  const authSecret = process.env.BETTER_AUTH_SECRET ?? '';
  if (authSecret.length < 32) throw new Error('BETTER_AUTH_SECRET must be set. See .env.example.');
  const atArgument = process.argv.find((value) => value.startsWith('--at='))?.slice(5);
  const at = atArgument ? new Date(atArgument) : new Date();
  if (Number.isNaN(at.getTime())) throw new Error('--at must be an ISO date and time.');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const emails = {
      priya: 'second.customer@foodz.example',
      mila: USER_FIXTURES.mila.email,
      hana: HANA.email,
      jordan: JORDAN.email,
      alex: 'kitchen@foodz.example',
    };
    const people = await prisma.user.findMany({
      where: { email: { in: Object.values(emails) } },
      select: { id: true, email: true, name: true },
    });
    const find = (email: string) => {
      const person = people.find((p) => p.email === email);
      if (!person) throw new Error(MISSING);
      return { id: person.id, name: person.name };
    };
    const admin = await prisma.user.findFirst({
      where: { role: 'admin', isDemo: false },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true },
    });
    if (!admin) throw new Error('Run the seed first.');

    // Robin's authenticator: the same on every run for the same secret, like the other sample staff.
    const context = await betterAuth({
      baseURL: 'http://localhost',
      secret: authSecret,
      database: prismaAdapter(prisma, { provider: 'postgresql' }),
    }).$context;
    const encrypt = (data: string) => symmetricEncrypt({ key: context.secretConfig, data });
    const twoFactor = {
      secret: await encrypt(staffTotpSecret(authSecret, ROBIN_ELLIS.email)),
      backupCodes: await encrypt(JSON.stringify([])),
    };
    const sample = await prisma.account.findFirst({
      where: { providerId: 'credential', user: { email: emails.priya } },
      select: { password: true },
    });

    const written = await prisma.$transaction(
      async (tx) => {
        const robin = await ensureRobinEllis(
          tx,
          { twoFactor, passwordHash: sample?.password ?? null },
          at,
        );
        return resetMenuAdminFixtures(
          tx,
          {
            admin,
            robin,
            alex: find(emails.alex),
            priya: find(emails.priya),
            hana: find(emails.hana),
            mila: find(emails.mila),
            jordan: find(emails.jordan),
          },
          at,
        );
      },
      { timeout: 60_000 },
    );

    // The storefront reads the catalog again on its next load (the cache's epoch).
    if (process.env.REDIS_URL) {
      const redis = new Redis(process.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
      });
      try {
        await redis.connect();
        await redis.incr('catalog:epoch');
      } catch {
        process.stdout.write('Catalog cache not expired: Redis is not reachable.\n');
      } finally {
        redis.disconnect();
      }
    }
    process.stdout.write(
      `Menu admin: ${written.dishes} dishes, ${written.orders} orders, ${written.reviews} rating, ${written.favorites} favorites.\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
