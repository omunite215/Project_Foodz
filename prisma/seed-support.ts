// Puts F10's support fixtures back (`npm run seed:support`, story Q10.1): cases 501–507 in their
// states and clocks, 510/511 and 520/521 decided, S3008–S3010, Priya's credit expiry, Hana's
// expired credit and Dana's practice credit. T is now, or `--at=2026-11-20T20:20:00-05:00`.
// Local and CI databases only; runs as the migrator role after the seed and `seed:partners`.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../server/db/generated/client';
import { sampleAccountsRefusal } from './seeding';
import { partnerFixtureId } from './seeding/partners';
import { resetSupportFixtures } from './seeding/support';

async function main() {
  const databaseUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!databaseUrl) throw new Error('DATABASE_MIGRATOR_URL must be set. See .env.example.');
  const refusal = sampleAccountsRefusal(databaseUrl, process.env);
  if (refusal) throw new Error(`The support fixtures are local and CI only, but ${refusal}.`);
  const atArgument = process.argv.find((value) => value.startsWith('--at='))?.slice(5);
  const at = atArgument ? new Date(atArgument) : new Date();
  if (Number.isNaN(at.getTime())) throw new Error('--at must be an ISO date and time.');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const people = await prisma.user.findMany({
      where: {
        email: {
          in: ['support@foodz.example', 'support2@foodz.example', 'demo.customer@foodz.example'],
        },
      },
      select: { id: true, email: true },
    });
    const idOf = (email: string) => people.find((person) => person.email === email)?.id ?? null;
    const morgan = idOf('support@foodz.example');
    if (!morgan)
      throw new Error('Run the seed with SEED_SAMPLE_ACCOUNTS=1 first (it adds Morgan and Noor).');
    if (!idOf('support2@foodz.example')) {
      console.warn(
        'Noor (support2@foodz.example) is missing: rerun the seed with SEED_SAMPLE_ACCOUNTS=1.',
      );
    }
    const partners = {
      luis: partnerFixtureId('luis'),
      diego: partnerFixtureId('diego'),
      grace: partnerFixtureId('grace'),
    };
    const found = await prisma.deliveryPartner.count({
      where: { id: { in: Object.values(partners) } },
    });
    if (found < 3) throw new Error('Run `npm run seed:partners` first.');
    const written = await prisma.$transaction(
      (tx) =>
        resetSupportFixtures(
          tx,
          { ...partners, morgan, dana: idOf('demo.customer@foodz.example') },
          at,
        ),
      { timeout: 120_000 },
    );
    console.warn(`Support fixtures: ${written} cases written for T = ${at.toISOString()}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
