// The whole local demo in one command (`npm run seed:demo`, F19 D1): the seed with the sample
// accounts, then every fixture in order, then the story's notices, messages, shared reviews and
// audit entries (prisma/seeding/demo.ts), all dated from now. Run it again at any time: each
// step puts its own rows back. Local and CI databases only; refused on a production deployment.
// With `--reset` (`npm run demo:reset`, D4) it first puts back what the demo accounts changed.
// The seed's output, sample passwords included, is printed as the seed prints it.
import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../server/db/generated/client';
import { isDeployedProduction } from '../server/deployment';
import { sampleAccountsRefusal } from './seeding';
import { resetDemoAccounts, writeDemoStory } from './seeding/demo';

/** In order: each step needs the ones before it (see the header of each script). */
const DEMO_STEPS = [
  ['the seed', 'prisma/seed.ts'],
  ['the order board', 'prisma/seed-board.ts'],
  ['partners', 'prisma/seed-partners.ts'],
  ['support cases and credit', 'prisma/seed-support.ts'],
  ['courier earnings', 'prisma/seed-earnings.ts'],
  ['customers and bans', 'prisma/seed-users.ts'],
  ['campaigns and codes', 'prisma/seed-promotions.ts'],
  ['four weeks of history', 'prisma/seed-analytics.ts'],
] as const;

function run(label: string, script: string, env: NodeJS.ProcessEnv) {
  process.stdout.write(`\n== ${label} (${script})\n`);
  // Run from the project folder, as npm runs it.
  const tsx = resolve('node_modules', 'tsx', 'dist', 'cli.mjs');
  const result = spawnSync(process.execPath, [tsx, script], { stdio: 'inherit', env });
  if (result.status !== 0) {
    throw new Error(`${label} failed (${script}). Nothing after it ran; fix it and run again.`);
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!databaseUrl) throw new Error('DATABASE_MIGRATOR_URL must be set. See .env.example.');
  if (isDeployedProduction(process.env)) {
    throw new Error(
      'The demo seed is for local and CI databases; this is a production deployment.',
    );
  }
  const refusal = sampleAccountsRefusal(databaseUrl, process.env);
  if (refusal) throw new Error(`The demo seed is for local and CI databases, but ${refusal}.`);
  const reset = process.argv.includes('--reset');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    if (reset) {
      const undone = await prisma.$transaction((tx) => resetDemoAccounts(tx), { timeout: 120_000 });
      process.stdout.write(
        `Demo accounts put back: ${undone.notices} notices, ${undone.settings} settings, ` +
          `${undone.demoMessages} demo messages, ${undone.favorites} favorites cleared.\n`,
      );
    }
    // The sample accounts are part of the demo's story (staff, couriers, customers).
    const env = { ...process.env, SEED_SAMPLE_ACCOUNTS: '1' };
    for (const [label, script] of DEMO_STEPS) run(label, script, env);

    process.stdout.write('\n== the story (notices, messages, shared reviews, audit entries)\n');
    const story = await prisma.$transaction((tx) => writeDemoStory(tx, new Date()), {
      timeout: 120_000,
    });
    process.stdout.write(
      `Story: ${story.notices} notices, ${story.messages} messages, ${story.reviews} shared ` +
        `reviews, ${story.auditEntries} audit entries.\n`,
    );
    process.stdout.write(
      [
        '',
        'Demo ready. Sign in with the DEMO_PASSWORD from .env:',
        '  demo.customer@foodz.example  Dana Customer (customer)',
        '  demo.partner@foodz.example   Riley Courier (courier app)',
        '  demo.admin@foodz.example     Demo Admin (read-only staff, no two-factor)',
        '',
      ].join('\n'),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
