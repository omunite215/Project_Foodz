import type { TestInfo } from '@playwright/test';
import { Client } from 'pg';
import { expectNoSidewaysScroll } from '../account/support';
import { expect, signInDemoAdmin, signInStaff, STAFF, test } from '../admin/support';
import { expectAccessibleBothThemes } from './support';

/*
 * The case page (F10 design 3.6 to 3.14, 3.25): the header, the holder line's Take and Release,
 * the request, messages and staff notes, a report with the courier's panel, and the demo
 * admin's masked case. It changes only 502 (take, release, a note) and reads 504 and 505.
 */

test.describe.configure({ mode: 'serial' });

const ids = new Map<number, string>();
const wide = (testInfo: TestInfo) => testInfo.project.name === 'support-1440';

test.beforeAll(async () => {
  const client = new Client({
    connectionString: process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    const result = await client.query<{ id: string; number: string }>(
      'SELECT id::text AS id, number::text AS number FROM support_cases WHERE number = ANY($1::bigint[])',
      [[501, 502, 503, 504, 505, 506, 507]],
    );
    for (const row of result.rows) ids.set(Number(row.number), row.id);
  } finally {
    await client.end();
  }
});

const caseUrl = (number: number) => {
  const id = ids.get(number);
  if (!id) throw new Error(`Case ${number} is missing: run seed:support first.`);
  return `/admin/support/${id}`;
};

test('Morgan reads a refund request, takes and releases it, and adds a note', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.support, caseUrl(502));
  await expect(page).toHaveTitle('Case 502 | Foodz Admin');
  await expect(
    page.getByRole('heading', { name: /^Hana K\.'s request about order S3002$/ }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What Hana asked for' })).toBeVisible();
  await expect(page.getByText('Paid in cash: money goes back as Foodz credit.')).toBeVisible();
  // The money block leads with what can still go back, then F5's rows (design 3.10, A72.1).
  const money = page.locator('section[aria-labelledby="case-money"]');
  await expect(money.getByText('Refundable now')).toBeVisible();
  await expect(money.getByText(/^Paid \$\d+\.\d{2} · refunded \$/)).toBeVisible();
  await expect(money.getByText('Subtotal')).toBeVisible();
  await expect(money.getByText('Total', { exact: true })).toBeVisible();
  // A72.1: the times (502 came 38 minutes after the window) and F5's timeline.
  const times = page.locator('section[aria-labelledby="case-times"]');
  await expect(times.getByText('Promised', { exact: true })).toBeVisible();
  await expect(times.getByText(/ · with the code$/)).toBeVisible();
  await expect(times.getByText('38 min', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Timeline' })).toBeVisible();
  expect(await page.locator('ol[aria-label="Order timeline"] > li').count()).toBeGreaterThan(4);
  await expect(page.getByRole('heading', { name: 'Customer', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Decide' }).first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);
  test.skip(!wide(testInfo), 'Changes case 502: once, at 1440.');

  await page.getByRole('button', { name: 'Take', exact: true }).click();
  await expect(page.getByText(/^You have this · since /)).toBeVisible();
  await page.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByText('Unassigned', { exact: true })).toBeVisible();

  await page.getByLabel('Add a note').fill('Called the kitchen about the late run.');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('Called the kitchen about the late run.')).toBeVisible();
});

test('flags, lines and the courier history read as words, never codes (U11, 3.13, 3.19)', async ({
  page,
}) => {
  await signInStaff(page, STAFF.support, caseUrl(501));
  const customer = page.locator('section[aria-labelledby="case-customer"]');
  await expect(customer.getByText(/^\d+ requests in 30 days: /)).toBeVisible();
  await expect(customer.getByRole('link', { name: /^Request \d/ })).toHaveCount(0);
  await expect(customer.getByText(/· New$/)).toHaveCount(0);
  await expectAccessibleBothThemes(page);

  await page.goto(caseUrl(503));
  await expect(
    page
      .locator('section[aria-labelledby="case-request"]')
      .getByText('Never arrived', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('never-arrived')).toHaveCount(0);

  // A72.4: a kitchen-wait report from a courier shows F8's times.
  await page.goto(caseUrl(507));
  await expect(
    page.getByText(/^Arrived at the kitchen .+ · picked up .+ · waited 25 min$/),
  ).toBeVisible();

  await page.goto(caseUrl(506));
  const courier = page.locator('section[aria-labelledby="case-courier"]');
  await expect(
    courier.getByText(/^\w{3} \d{1,2} · [A-Z][a-z ]+ · (warned|suspended|upheld)$/).first(),
  ).toBeVisible();
  await expect(courier.getByText(/\b(RUDE|LATE|EXTRA_MONEY)\b/)).toHaveCount(0);
});

test('a request waiting for the customer says so', async ({ page }) => {
  await signInStaff(page, STAFF.support, caseUrl(504));
  // The bar is drawn once per breakpoint; the visible one counts.
  await expect(
    page
      .getByText(/^Waiting for Hana's answer/)
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Messages with Hana' })).toBeVisible();
  await expect(page.getByText('Question').first()).toBeVisible();
});

test("a report about a courier shows the courier's side", async ({ page }) => {
  await signInStaff(page, STAFF.support, caseUrl(505));
  // S3005's customer is whoever the customer spec handed it to: the heading names her.
  await expect(page.getByRole('heading', { name: /^\p{Lu}\p{Ll}+'s report$/u })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open partner page' })).toBeVisible();
  await expectAccessibleBothThemes(page);

  // The partner page's fourth tab (design 3.23).
  await page.getByRole('link', { name: 'Open partner page' }).click();
  await expect(page).toHaveTitle('Partner reports | Foodz Admin', { timeout: 30_000 });
  await expect(
    page
      .getByRole('navigation', { name: 'Partner sections' })
      .getByRole('link', { name: 'Reports' }),
  ).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: /^Reports about / })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Case 505' }).first()).toBeVisible();
  await expectAccessibleBothThemes(page);
});

test('the demo admin reads a real case masked', async ({ page }) => {
  await signInDemoAdmin(page, caseUrl(502));
  await expect(page.getByText('Hidden for demo staff')).toBeVisible();
  await expect(page.getByText('Read-only in the demo').first()).toBeVisible();
  await expect(page.getByText('What Hana asked for')).toHaveCount(0);
});
