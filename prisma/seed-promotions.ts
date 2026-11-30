// Puts F12's fixtures back (`npm run seed:promotions`, contract §23): campaigns in every state with
// their history, the free-delivery bar's subtitle, THAI20 and FIRSTBITE, KBBQ5's uses, LASTONE and
// FIRST100. T is now, or `--at=2026-12-04T17:30:00-05:00`. Local and CI databases only; runs as the
// migrator role after the seed, `seed:users` and `seed:support`.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import Redis from 'ioredis';
import { PrismaClient } from '../server/db/generated/client';
import { sampleAccountsRefusal } from './seeding';
import { HANA } from './seeding/earnings';
import { resetPromotionFixtures } from './seeding/promotions';
import { JORDAN } from './seeding/support';
import { USER_FIXTURES } from './seeding/users';

const MISSING = 'Run seed:users and seed:support first.';

async function main() {
  const databaseUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!databaseUrl) throw new Error('DATABASE_MIGRATOR_URL must be set. See .env.example.');
  const refusal = sampleAccountsRefusal(databaseUrl, process.env);
  if (refusal) throw new Error(`The promotions fixtures are local and CI only, but ${refusal}.`);
  const atArgument = process.argv.find((value) => value.startsWith('--at='))?.slice(5);
  const at = atArgument ? new Date(atArgument) : new Date();
  if (Number.isNaN(at.getTime())) throw new Error('--at must be an ISO date and time.');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const emails = {
      mila: USER_FIXTURES.mila.email,
      ezra: USER_FIXTURES.ezra.email,
      hana: HANA.email,
      jordan: JORDAN.email,
      sam: 'suspended.customer@foodz.example',
      taylor: 'editor@foodz.example',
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
    const result = await prisma.$transaction(
      (tx) =>
        resetPromotionFixtures(
          tx,
          {
            admin,
            taylor: find(emails.taylor),
            mila: find(emails.mila),
            ezra: find(emails.ezra),
            hana: find(emails.hana),
            jordan: find(emails.jordan),
            sam: find(emails.sam),
          },
          at,
        ),
      { timeout: 60_000 },
    );

    // The storefront reads the catalog again on its next load (the cache's epoch). The start and
    // end jobs pick the scheduled campaigns up through the sweep within five minutes.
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
      `Promotions: ${result.campaigns} campaigns (${result.scheduled.length} scheduled), ${result.coupons} coupons, ${result.versions} versions, ${result.uses} uses.\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
