import type { Page, TestInfo } from '@playwright/test';
import { Client } from 'pg';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  adminTotpSecret,
  freshTotp,
  signIn,
} from '../account/support';
import {
  ACCOUNTS,
  codeFor,
  expect,
  open,
  SAMPLE_PASSWORD,
  signInStaff,
  STAFF,
  test,
} from '../admin/support';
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

test("ADMIN can remove 501's credit from the order detail and the case (A78.2)", async ({
  page,
}) => {
  const secret = adminTotpSecret();
  test.skip(
    !secret || !ADMIN_PASSWORD,
    'Needs the seeded admin (E2E_SEED_OUTPUT, SEED_ADMIN_PASSWORD).',
  );
  const [order] = await sql<{ id: string }>(
    "SELECT id::text AS id FROM orders WHERE number = 'S3001'",
  );
  test.skip(!order, 'S3001 is missing: run seed:support first.');
  await open(page, `/sign-in?callbackUrl=${encodeURIComponent(`/admin/orders/${order!.id}`)}`);
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('6-digit code').fill(await freshTotp(secret!));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  await page.waitForLoadState('networkidle');

  const support = page.getByRole('region', { name: 'Support' });
  await support
    .getByRole('button', { name: /^More actions for credit / })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Remove credit' }).click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: /^Remove Hana K\.'s \$\d+\.\d{2} credit\?$/ }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep credit' }).click();
  await expect(dialog).toBeHidden();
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
  await expectSettling(page);
  await expect(page.locator(':focus')).toHaveText('Dismissed', { timeout: 10_000 });

  const id = ids.get(506);
  test.skip(!id, "Case 506 isn't open.");
  await open(page, `/admin/support/${id}`);
  await expect(page).toHaveTitle('Case 506 | Foodz Admin');
  await page.getByRole('button', { name: 'Decide' }).first().click();
  dialog = page.getByRole('dialog');
  await dialog.getByText('Uphold', { exact: true }).click();
  await dialog.getByLabel(/^Warn /).check();
  await expect(dialog.getByLabel(/^Message for /)).not.toHaveValue('');
  await dialog.getByRole('button', { name: /^Uphold and warn / }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expectSettling(page);
  await expect(page.locator(':focus')).toHaveText('Upheld', { timeout: 10_000 });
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

/**
 * The moment a dialog closes after a done action (design 3.15): no Decide can be pressed while the
 * case reads back, and focus hasn't dropped to the top of the page.
 */
async function expectSettling(page: Page) {
  const pressable = await page
    .getByRole('button', { name: 'Decide' })
    .evaluateAll(
      (buttons) =>
        buttons.filter(
          (button) => button.getAttribute('aria-disabled') !== 'true' && button.checkVisibility(),
        ).length,
    );
  expect(pressable).toBe(0);
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
}

/** One query as the migrator, which owns the support tables. */
async function sql<Row extends object>(text: string, values: unknown[] = []): Promise<Row[]> {
  const client = new Client({
    connectionString: process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return (await client.query<Row>(text, values)).rows;
  } finally {
    await client.end();
  }
}

test('a question and a decision reach her open help page at once, read there once, with no notice over it (S3.3)', async ({
  page,
  browser,
}) => {
  test.skip(!SAMPLE_PASSWORD, 'Needs the sample password (E2E_SEED_OUTPUT).');
  const [order] = await sql<{ id: string }>(
    `UPDATE orders SET user_id = (SELECT id FROM users WHERE email = $1)
      WHERE number = 'S3005' RETURNING id::text AS id`,
    [ACCOUNTS.second],
  );
  test.skip(!order, 'S3005 is missing: run seed:support first.');

  // Priya on her phone, the help page open. Her request is the customer spec's, or sent here.
  const her = await browser.newPage({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });
  await signIn(her, ACCOUNTS.second, SAMPLE_PASSWORD);
  const findOpenRequest = async () =>
    (
      await sql<{ id: string }>(
        `SELECT id::text AS id FROM support_cases
          WHERE order_id = $1 AND kind = 'REFUND' AND status IN ('SENT', 'IN_REVIEW')
          ORDER BY sent_at DESC LIMIT 1`,
        [order!.id],
      )
    )[0]?.id;
  if (!(await findOpenRequest())) {
    await her.goto(`/orders/${order!.id}/help?kind=food`);
    await her.getByRole('checkbox', { name: /^Kimchi × 1/ }).check();
    await her
      .getByRole('group', { name: 'What was wrong with Kimchi?' })
      .getByText('Missing')
      .click();
    await her.getByRole('button', { name: 'Send request' }).first().click();
  }
  await her.goto(`/orders/${order!.id}/help`);
  await expect(her.getByRole('heading', { level: 2, name: /^Request sent · / })).toBeVisible({
    timeout: 15_000,
  });
  // What her screen reader is handed, in order.
  await her.evaluate(() => {
    const said: string[] = [];
    Reflect.set(window, '__said', said);
    new MutationObserver(() => {
      for (const region of document.querySelectorAll('[aria-live]')) {
        const text = region.textContent?.trim();
        if (text && said.at(-1) !== text) said.push(text);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const said = () => her.evaluate(() => Reflect.get(window, '__said') as string[]);

  const caseId = await findOpenRequest();
  test.skip(!caseId, 'No open request on S3005.');
  await signInStaff(page, STAFF.support, `/admin/support/${caseId}`);
  await page.getByRole('button', { name: 'Take', exact: true }).click();
  await expect(page.getByText(/^You have this · since /)).toBeVisible();
  await expect(her.getByRole('heading', { name: "We're looking at your request" })).toBeVisible({
    timeout: 2_500,
  });

  await page.getByRole('button', { name: 'Ask the customer' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Question for Priya').fill('Was the lid on the kimchi tub?');
  await pressWithCode(page, /^Send question$/);
  await expect(dialog).toBeHidden({ timeout: 15_000 });

  // Within 2 seconds of the answer (S3.3), with no notice on this page (design 5).
  await expect(her.getByRole('heading', { name: 'We need a little more from you' })).toBeVisible({
    timeout: 2_500,
  });
  // The question shows once, in the thread (P4).
  await expect(her.locator('#request').getByText('Was the lid on the kimchi tub?')).toHaveCount(1);
  const notice = her.getByRole('button', { name: 'Dismiss notice about order S3005' });
  await her.waitForTimeout(1_500);
  await expect(notice).toHaveCount(0);
  expect((await said()).filter((text) => /a little more/i.test(text))).toHaveLength(1);

  // The decision: on her page within 2 seconds, read once, no notice (S3.3, design 5). On
  // Morgan's, the case changes at once and focus lands on the outcome (design 3.15).
  await her.getByLabel('Your reply').fill('Yes, the lid was on and the tub was sealed.');
  await her.getByRole('button', { name: 'Send reply' }).click();
  const decide = page.getByRole('button', { name: 'Decide' }).first();
  await expect(decide).toBeEnabled({ timeout: 10_000 });
  await decide.click();
  await dialog.getByRole('button', { name: 'All dishes: All' }).click();
  await pressWithCode(page, /^Approve \$\d+\.\d{2} as credit$/);
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expectSettling(page);
  const outcome = page.getByRole('heading', { name: /^Approved \$\d+\.\d{2} as credit$/ });
  await expect(outcome).toBeFocused({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Decide' })).toHaveCount(0);
  await expect(her.getByRole('heading', { name: /^Approved/ })).toBeVisible({ timeout: 2_500 });
  await her.waitForTimeout(1_500);
  await expect(notice).toHaveCount(0);
  expect((await said()).filter((text) => /approved/i.test(text))).toHaveLength(1);
  await her.close();
});
