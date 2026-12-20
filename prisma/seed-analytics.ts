// Writes F16's sample history (`npm run seed:analytics`, F19 D2): 28 store days ending today
// (`--days=N` for another length, up to 366), dates relative to now, so the Overview has figures
// in every section. A rerun replaces only its own rows. Local and CI databases only; runs as the
// migrator role, after the seed with SEED_SAMPLE_ACCOUNTS=1. Prints counts only.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../server/db/generated/client';
import { sampleAccountsRefusal } from './seeding';
import { HISTORY_DAYS, MAX_HISTORY_DAYS, writeAnalyticsHistory } from './seeding/analytics-history';

function daysArgument(): number {
  const value = process.argv.find((arg) => arg.startsWith('--days='))?.slice(7);
  if (value === undefined) return HISTORY_DAYS;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_HISTORY_DAYS) {
    throw new Error(`--days must be a whole number from 1 to ${MAX_HISTORY_DAYS}.`);
  }
  return days;
}

async function main() {
  const databaseUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!databaseUrl) throw new Error('DATABASE_MIGRATOR_URL must be set. See .env.example.');
  const refusal = sampleAccountsRefusal(databaseUrl, process.env);
  if (refusal) throw new Error(`The sample history is local and CI only, but ${refusal}.`);
  const days = daysArgument();

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@foodz.example';
    const staff = await prisma.user.findMany({
      where: { email: { in: ['support@foodz.example', adminEmail] } },
      select: { id: true, email: true },
    });
    const morgan = staff.find((user) => user.email === 'support@foodz.example');
    const admin = staff.find((user) => user.email === adminEmail);
    if (!morgan || !admin) throw new Error('Run the seed with SEED_SAMPLE_ACCOUNTS=1 first.');
    const counts = await prisma.$transaction(
      (tx) =>
        writeAnalyticsHistory(tx, { morgan: morgan.id, admin: admin.id }, { at: new Date(), days }),
      { timeout: 300_000 },
    );
    console.warn(
      `Sample history: ${days} days, ${counts.orders} orders (${counts.delivered} delivered, ` +
        `${counts.cancelled} cancelled, ${counts.abandoned} abandoned at payment) from ` +
        `${counts.customers} sample customers, ${counts.couriers} couriers.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
