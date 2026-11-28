import type { Page, TestInfo } from '@playwright/test';
import { Client } from 'pg';
import { codeFor, expect, signInStaff, STAFF, test } from '../admin/support';
import { expectAccessibleBothThemes } from './support';

/*
 * The staff decisions (F10 design 3.15 to 3.19): deciding 501 as credit with the code step,
 * rejecting 503 with a required reason, dismissing 505 and upholding 506 with a warning. They
 * change these cases for good, so they run in their own project after the read-only ones, once,
 * at 1440 (playwright.config.ts `support-decisions`).
 */

test.describe.configure({ mode: 'serial' });

const ids = new Map<number, string>();
const wide = (testInfo: TestInfo) => testInfo.project.name === 'support-decisions';

test.beforeAll(async () => {
  const client = new Client({
    connectionString: process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    const result = await client.query<{ id: string; number: string; status: string }>(
      'SELECT id::text AS id, number::text AS number, status FROM support_cases WHERE number = ANY($1::bigint[])',
      [[501, 503, 505, 506]],
    );
    for (const row of result.rows) {
      if (row.status === 'SENT' || row.status === 'IN_REVIEW') ids.set(Number(row.number), row.id);
    }
  } finally {
    await client.end();
  }
});

async function openCase(page: Page, number: number) {
  const id = ids.get(number);
  test.skip(!id, `Case ${number} isn't open: run seed:support first.`);
  await signInStaff(page, STAFF.support, `/admin/support/${id}`);
  await expect(page).toHaveTitle(`Case ${number} | Foodz Admin`);
}

/** Presses the action; when the server asks for the code step, enters it and presses again. */
async function pressWithCode(page: Page, name: RegExp) {
  const dialog = page.getByRole('dialog');
  const code = dialog.getByLabel('6-digit code from your authenticator app');
  await dialog.getByRole('button', { name }).click();
  await Promise.race([
    code.waitFor({ timeout: 15_000 }),
    dialog.waitFor({ state: 'hidden', timeout: 15_000 }),
  ]).catch(() => undefined);
  if (await code.isVisible().catch(() => false)) {
    await code.fill(await codeFor(STAFF.support));
    await dialog.getByRole('button', { name }).click();
  }
}

test('Decide on 501: every dish needs a choice, then credit with the code step', async ({
  page,
}, testInfo) => {
  await openCase(page, 501);
  await page.getByRole('button', { name: 'Decide' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: /^Decide Hana K\.'s request about order S3001$/ }),
  ).toBeVisible();
  await expect(
    dialog.getByText('Choose All, Half, None or Other for each dish.').first(),
  ).toBeVisible();
  await expectAccessibleBothThemes(page);
  test.skip(!wide(testInfo), 'Decides 501: once, at 1440.');

  await dialog.getByRole('button', { name: 'All dishes: All' }).click();
  await expect(
    dialog.getByRole('button', { name: /^Approve \$\d+\.\d{2} as credit$/ }),
  ).toBeVisible();
  await pressWithCode(page, /^Approve \$\d+\.\d{2} as credit$/);
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(
    page.getByRole('heading', { name: /^Approved \$\d+\.\d{2} as credit$/ }),
  ).toBeVisible();
});

test('Reject 503: every dish at None asks for the reason the customer sees', async ({
  page,
}, testInfo) => {
  test.skip(!wide(testInfo), 'Decides 503: once, at 1440.');
  await openCase(page, 503);
  await page.getByRole('button', { name: 'Decide' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'All dishes: None' }).click();
  await dialog.getByRole('button', { name: 'Reject request' }).click();
  await expect(dialog.getByText('Choose a reason.')).toBeVisible();
  await dialog.getByLabel('Our records show the order was complete.').check();
  await dialog.getByRole('button', { name: 'Reject request' }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Rejected' })).toBeVisible();
});

test('Dismiss 505 and uphold 506 with a warning', async ({ page }, testInfo) => {
  test.skip(!wide(testInfo), 'Decides 505 and 506: once, at 1440.');
  await openCase(page, 505);
  await page.getByRole('button', { name: 'Decide' }).first().click();
  let dialog = page.getByRole('dialog');
  await dialog.getByText('Dismiss', { exact: true }).click();
  await dialog.getByLabel('Not supported by the evidence').check();
  await dialog.getByRole('button', { name: 'Dismiss report' }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.getByText('Dismissed').first()).toBeVisible();

  const id = ids.get(506);
  test.skip(!id, "Case 506 isn't open.");
  await page.goto(`/admin/support/${id}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Decide' }).first().click();
  dialog = page.getByRole('dialog');
  await dialog.getByText('Uphold', { exact: true }).click();
  await dialog.getByLabel(/^Warn /).check();
  await expect(dialog.getByLabel(/^Message for /)).not.toHaveValue('');
  await dialog.getByRole('button', { name: /^Uphold and warn / }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.getByText('Upheld').first()).toBeVisible();
});

test("the order detail lists the order's cases in its Support section", async ({ page }) => {
  const client = new Client({
    connectionString: process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  let orderId: string | undefined;
  try {
    const found = await client.query<{ id: string }>(
      "SELECT id::text AS id FROM orders WHERE number = 'S3006'",
    );
    orderId = found.rows[0]?.id;
  } finally {
    await client.end();
  }
  test.skip(!orderId, 'S3006 is missing: run seed:support first.');
  await signInStaff(page, STAFF.support, `/admin/orders/${orderId}`);
  const section = page.getByRole('region', { name: 'Support' });
  await expect(section.getByRole('link', { name: /^Case 506 · About a courier · / })).toBeVisible();
});
