import { execSync } from 'node:child_process';
import { test } from '@playwright/test';
import Redis from 'ioredis';
import { Client } from 'pg';
import { ACCOUNTS } from '../account/support';

/*
 * F10's fixtures, once per run (playwright.config.ts `support-setup`): cases 501–507 in their
 * states and clocks, the decided cases, S3008–S3010, the customers' credits and Dana's practice
 * credit (`npm run seed:support`, story Q10.1). The spec files share them and keep to their own
 * orders and cases.
 *
 * The sample customer's F10 limits start fresh too (10 requests a day, S8.3): earlier runs on the
 * same day would otherwise use them up, and a rerun would fail on "You've sent a lot of requests
 * today". Only her own keys go.
 *
 * An urgent case left open by an earlier session (a courier's accident report sent by hand) would
 * put the urgent banner on every staff page the specs scan; it stops being urgent here. The
 * fixtures' own cases are left as the seed made them.
 */

const LIMITS = ['help.request', 'help.message', 'report.courier', 'upload.support-photo'];
/** Luis's report limits too: earlier rounds on the same day would use them up (10 a day). */
const COURIER = 'luis.partner@foodz.example';
const COURIER_LIMITS = ['partner.report', 'partner.problem', 'upload.support-photo'];
/** The seed's own cases (prisma/seeding/support.ts `CASE_NUMBERS`). */
const CASE_NUMBERS = [501, 502, 503, 504, 505, 506, 507, 510, 511, 520, 521];

test('the support fixtures are in place', async () => {
  execSync('npm run seed:support', { stdio: 'ignore', env: process.env, timeout: 150_000 });

  const client = new Client({
    connectionString: process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  let userId: string | undefined;
  let courierId: string | undefined;
  try {
    const found = await client.query<{ id: string }>(
      'SELECT id::text AS id FROM users WHERE email = $1',
      [ACCOUNTS.second],
    );
    userId = found.rows[0]?.id;
    const courier = await client.query<{ id: string }>(
      'SELECT id::text AS id FROM users WHERE email = $1',
      [COURIER],
    );
    courierId = courier.rows[0]?.id;
    await client.query(
      `UPDATE support_cases SET urgent = false
        WHERE urgent AND status IN ('SENT', 'IN_REVIEW') AND number <> ALL($1::bigint[])`,
      [CASE_NUMBERS],
    );
  } finally {
    await client.end();
  }
  const url = process.env.REDIS_URL;
  if (!userId || !url) return;
  const redis = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await redis.connect();
    await redis.del(...LIMITS.map((policy) => `rl:${policy}:user:${userId}`));
    if (courierId) {
      await redis.del(...COURIER_LIMITS.map((policy) => `rl:${policy}:user:${courierId}`));
    }
  } finally {
    redis.disconnect();
  }
});
