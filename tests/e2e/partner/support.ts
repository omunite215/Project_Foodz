import type { Page, TestInfo } from '@playwright/test';
import { Client } from 'pg';
import { DEMO_PASSWORD, expect, open, SAMPLE_PASSWORD, test } from '../account/support';
import { expectNoAxeViolations } from '../admin/support';

/*
 * The partner app's suites (tests/e2e/partner). They use the F6 fixtures: run the seed with
 * sample accounts, then `npm run seed:partners` before each session. They run only with
 * E2E_PARTNER=1 (playwright.config.ts), at 360, 375 and 1440 px.
 */

export { DEMO_PASSWORD, expect, expectNoAxeViolations, open, SAMPLE_PASSWORD, test };

export const PARTNERS = {
  marco: 'applying.customer@foodz.example',
  ana: 'pending.partner@foodz.example',
  kwame: 'changes.partner@foodz.example',
  jonas: 'rejected.partner@foodz.example',
  mei: 'reapply.partner@foodz.example',
  diego: 'approved.partner@foodz.example',
  grace: 'stale.partner@foodz.example',
  victor: 'suspended.partner@foodz.example',
  riley: 'demo.partner@foodz.example',
} as const;

/** Route R from the story: the kitchen, then about 234 m a step towards Faneuil Hall. */
export const ROUTE = {
  R0: { latitude: 42.3505, longitude: -71.045 },
  R2: { latitude: 42.3537, longitude: -71.0487 },
} as const;

export const projectOf = (testInfo: TestInfo) => testInfo.project.name;

/**
 * axe on a screen taller than the phone: from its end, so no control sits half under the
 * sticky dock and tab bar at the moment of the check (target size counts only the uncovered
 * part, which depends on where the page happens to be scrolled).
 */
export async function expectNoAxeViolationsAtEnd(page: Page) {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expectNoAxeViolations(page);
}

/** Signs a partner or applicant in and lands on `path` (P7.3: partners land on /partner). */
export async function signInTo(page: Page, email: string, path = '/partner', password?: string) {
  await open(page, `/sign-in?callbackUrl=${encodeURIComponent(path)}`);
  await page.getByLabel('Email').fill(email);
  await page
    .getByLabel('Password', { exact: true })
    .fill(password ?? (email === PARTNERS.riley ? DEMO_PASSWORD : SAMPLE_PASSWORD));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname.startsWith('/partner'), { timeout: 30_000 });
  await page.waitForLoadState('networkidle');
}

const withDatabase = async <T>(work: (client: Client) => Promise<T>) => {
  const client = new Client({
    connectionString: process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

/**
 * Dispatch skips this partner for the orders searching now (but `keep`), as it skips a courier
 * who gave an order back. On a board-seeded stack the orders taken off in offers.spec are still
 * searching, and they would be offered to him over the screen under test. The function it returns
 * takes him off those orders' lists again, and only those.
 */
export async function skipForSearchingOrders(
  email: string,
  { keep = [] }: { keep?: readonly string[] } = {},
) {
  const added = await withDatabase(async (client) => {
    const result = await client.query<{ id: string; partner: string }>(
      `UPDATE deliveries d SET excluded_partner_ids = array_append(d.excluded_partner_ids, p.id)
         FROM delivery_partners p JOIN users u ON u.id = p.user_id, orders o
        WHERE u.email = $1 AND o.id = d.order_id AND NOT (o.number = ANY ($2::text[]))
          AND d.status = 'SEARCHING' AND NOT (p.id = ANY (d.excluded_partner_ids))
        RETURNING d.id::text AS id, p.id::text AS partner`,
      [email, [...keep]],
    );
    return result.rows;
  });
  return async () => {
    if (added.length === 0) return;
    await withDatabase((client) =>
      client.query(
        `UPDATE deliveries SET excluded_partner_ids = array_remove(excluded_partner_ids, $2::uuid)
          WHERE id = ANY ($1::uuid[])`,
        [added.map((row) => row.id), added[0]!.partner],
      ),
    );
  };
}
