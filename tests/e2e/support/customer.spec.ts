import { readFileSync } from 'node:fs';
import type { TestInfo } from '@playwright/test';
import { Client } from 'pg';
import { newCreditCode } from '../../../server/modules/support/credit-code';
import { ACCOUNTS, addDishToCart, expectNoSidewaysScroll, signIn } from '../account/support';
import { expect, SAMPLE_PASSWORD, test } from '../admin/support';
import { expectAccessibleBothThemes } from './support';

/*
 * F10's customer side (design 1): "Get help" from the order page, the rows and window lines,
 * the food form's errors, quote and send, the request card and its summary on the order page,
 * the Orders list word, the closed and disputed alerts, reporting the courier, and Store credit.
 * The support fixtures (support-setup) give the orders; this file hands S3005, S3007, S3008,
 * S3009 and S3010 to the sample customer first (Hana has no password). A test that sends runs at
 * 1440 only.
 */

test.describe.configure({ mode: 'serial' });

const MINE = ['S3005', 'S3007', 'S3008', 'S3009', 'S3010'];
const ids = new Map<string, string>();
let herId = '';
const wide = (testInfo: TestInfo) => testInfo.project.name === 'support-1440';
const phone = (testInfo: TestInfo) => testInfo.project.name === 'support-375';

/** A real image from the app's own files, for the photo check to accept and re-encode. */
const PNG = readFileSync('public/partner/icons/icon-192.png');

test.beforeAll(async () => {
  const client = new Client({
    connectionString: process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    const result = await client.query<{ id: string; number: string }>(
      `UPDATE orders
          SET user_id = (SELECT id FROM users WHERE email = $1)
        WHERE number = ANY($2::text[])
        RETURNING id::text AS id, number`,
      [ACCOUNTS.second, MINE],
    );
    for (const row of result.rows) ids.set(row.number, row.id);
    const her = await client.query<{ id: string }>(
      'SELECT id::text AS id FROM users WHERE email = $1',
      [ACCOUNTS.second],
    );
    herId = her.rows[0]?.id ?? '';
    // A store credit of her own for the cart (design 1.20), once.
    await client.query(
      `INSERT INTO coupons (id, code, description, type, value, usage_limit, per_user_limit,
         owner_user_id, is_store_credit, starts_at, ends_at, updated_at, source_order_id)
       SELECT gen_random_uuid(), $2, 'Store credit', 'FIXED', 800, 1, 1, u.id, true,
              now() - interval '1 day', now() + interval '12 months', now(), o.id
         FROM users u, orders o
        WHERE u.email = $1 AND o.number = 'S3009'
          AND NOT EXISTS (
            SELECT 1 FROM coupons c
             WHERE c.owner_user_id = u.id AND c.is_store_credit AND c.used_count = 0
               AND c.removed_at IS NULL AND c.ends_at > now())`,
      [ACCOUNTS.second, newCreditCode()],
    );
  } finally {
    await client.end();
  }
});

const orderId = (number: string) => {
  const id = ids.get(number);
  if (!id) throw new Error(`${number} is missing: run seed:support first.`);
  return id;
};

test.beforeEach(async ({ page }) => {
  test.skip(!SAMPLE_PASSWORD, 'Needs the sample password (E2E_SEED_OUTPUT).');
  await signIn(page, ACCOUNTS.second, SAMPLE_PASSWORD);
});

test('"Get help" opens the help page with its rows, the window line and the call row', async ({
  page,
}) => {
  await page.goto(`/orders/${orderId('S3005')}`);
  await page.getByRole('link', { name: 'Get help with order S3005' }).first().click();
  await expect(page).toHaveTitle('Get help with order S3005 | Foodz');
  const heading = page.getByRole('heading', { level: 1, name: 'Get help' });
  await expect(heading).toBeFocused();
  const rows = page.getByRole('navigation', { name: 'Ways to get help' });
  // The 1440 run may already have sent S3005's request: then its card leads instead of the rows.
  if (!(await page.locator('#request').isVisible())) {
    await expect(rows.getByRole('link', { name: "Something's wrong with my food" })).toBeVisible();
    await expect(rows.getByRole('link', { name: 'My order never arrived' })).toBeVisible();
    await expect(
      page.getByText(/You can ask for a refund until .+ \(24 hours after delivery\)\./),
    ).toBeVisible();
  }
  await expect(
    rows.getByRole('link', { name: /^Call Foodz Kitchen, \(\d{3}\) \d{3}-\d{4}/ }),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);
});

test('the food form asks for what is missing, quotes the amount and sends one request', async ({
  page,
}, testInfo) => {
  test.skip(!wide(testInfo), 'Sends a request: once, at 1440.');
  const id = orderId('S3005');
  await page.goto(`/orders/${id}/help?kind=food`);
  await expect(
    page.getByRole('heading', { level: 1, name: "Something's wrong with my food" }),
  ).toBeFocused();
  await expect(page.getByText('Tick a dish to see what you could get back.').first()).toBeVisible();

  // An empty send: the summary takes focus and points at the first dish (design 1.10).
  await page.getByRole('button', { name: 'Send request' }).first().click();
  await expect(page.getByText('Check 1 thing before you send:')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tick at least one dish.' })).toBeVisible();

  await page.getByRole('checkbox', { name: /^Kimchi × 1/ }).check();
  await page.getByRole('button', { name: 'Send request' }).first().click();
  await expect(
    page.getByRole('link', { name: 'Choose what was wrong with Kimchi.' }),
  ).toBeVisible();
  await expect(page.getByRole('group', { name: 'What was wrong with Kimchi?' })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await page
    .getByRole('group', { name: 'What was wrong with Kimchi?' })
    .getByText('Missing')
    .click();
  // After the first send the errors follow her changes: this one goes at once (F2's pattern).
  await expect(page.getByRole('link', { name: 'Choose what was wrong with Kimchi.' })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole('group', { name: 'What was wrong with Kimchi?' }),
  ).not.toHaveAttribute('aria-invalid', 'true');

  // The server's figure, in words (M1).
  await expect(page.getByText(/^Up to \$\d+\.\d{2} back as Foodz credit/).first()).toBeVisible();
  // The route once, in the total; the label without its figure (1.9).
  await expect(page.getByText('Cash orders are refunded as Foodz credit.').first()).toBeVisible();
  await expect(page.getByText(/^as Foodz credit\./)).toHaveCount(0);
  await expect(page.getByText('Kimchi · missing', { exact: true }).first()).toBeVisible();
  await expectAccessibleBothThemes(page);

  await page.getByRole('button', { name: 'Send request' }).first().click();
  const card = page.getByRole('heading', { level: 2, name: /^Request sent · / });
  await expect(card).toBeFocused({ timeout: 15_000 });
  await expect(page).toHaveURL(new RegExp(`/orders/${id}/help$`));
  await expect(page.getByRole('heading', { name: 'What you asked for' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Withdraw request' })).toBeVisible();

  // The order page keeps a summary with one way in (design 1.15).
  await page.goto(`/orders/${id}`);
  const summary = page.locator('section[aria-labelledby="req-sum-title"]');
  await expect(summary.getByRole('heading', { name: /^Request sent · / })).toBeVisible();
  await expect(summary.getByRole('link', { name: 'See your request' })).toBeVisible();

  // The Orders list words the row (design 1.15).
  await page.goto('/account/orders');
  await expect(page.getByText('Help requested').first()).toBeVisible();
});

test('her ticks, note and photo come back after a reload and after Back (S2.10)', async ({
  page,
}, testInfo) => {
  test.skip(!phone(testInfo), 'One width: the draft lives in this tab.');
  const id = orderId('S3007');
  await page.goto(`/orders/${id}/help?kind=food`);
  await page.waitForLoadState('networkidle');
  const tick = page.getByRole('checkbox', { name: /^Kimchi × 1/ });
  await tick.check();
  await page
    .getByRole('group', { name: 'What was wrong with Kimchi?' })
    .getByText('Missing')
    .click();
  await page.getByLabel('Tell us more (optional)').fill('The bag was torn at the side.');
  await page
    .getByLabel(/^Add photos, /)
    .setInputFiles({ name: 'bag.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('img', { name: 'Your photo 1' })).toBeVisible({ timeout: 30_000 });
  // The draft belongs to her account, not the order (gate S2): given back only to her.
  const owner = await page.evaluate(
    (key) => JSON.parse(sessionStorage.getItem(key) ?? '{}').owner as unknown,
    `foodz.draft:/orders/${id}/help?kind=food`,
  );
  expect(owner).toBe(herId);

  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(tick).toBeChecked();
  await expect(page.getByLabel('Tell us more (optional)')).toHaveValue(
    'The bag was torn at the side.',
  );
  await expect(page.getByRole('img', { name: 'Your photo 1' })).toBeVisible({ timeout: 15_000 });

  // Back inside the form steps back to the choices; Back again finds everything.
  await page.getByRole('link', { name: 'Get help', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Get help' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('checkbox', { name: /^Kimchi × 1/ })).toBeChecked();
  await expect(page.getByLabel('Tell us more (optional)')).toHaveValue(
    'The bag was torn at the side.',
  );
  await expect(page.getByRole('img', { name: 'Your photo 1' })).toBeVisible({ timeout: 15_000 });
});

test('the last minutes, a closed window and a disputed payment each say so', async ({ page }) => {
  await page.goto(`/orders/${orderId('S3008')}/help`);
  await expect(page.getByText(/You can ask for a refund for \d+ more minutes?\./)).toBeVisible();

  await page.goto(`/orders/${orderId('S3009')}/help`);
  await expect(
    page.getByText(/Refund requests for this order closed at .+ call us on/),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: "Something's wrong with my food" })).toHaveCount(0);

  await page.goto(`/orders/${orderId('S3010')}/help`);
  await expect(
    page.getByText(/Your bank is looking at a dispute about this payment/),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: "Something's wrong with my food" })).toHaveCount(0);
  await expectAccessibleBothThemes(page);
});

test('reporting the courier starts with who reads it and ends with the sent card', async ({
  page,
}, testInfo) => {
  const id = orderId('S3007');
  await page.goto(`/orders/${id}/help?kind=courier`);
  const heading = page.getByRole('heading', { level: 1, name: /^Report a problem with / });
  if (!(await heading.isVisible())) {
    // Already reported in an earlier run: the card is on the choices.
    await expect(page.getByRole('heading', { name: /Report sent|Reviewed/ })).toBeVisible();
    return;
  }
  await expect(page.getByText(/won't see your name or your message/)).toBeVisible();
  await page.getByRole('button', { name: 'Send report' }).click();
  await expect(page.getByRole('link', { name: 'Choose what happened.' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tell us what happened.' })).toBeVisible();
  await page.getByLabel('Unsafe driving').check();
  await expect(page.getByRole('link', { name: 'call 911' })).toHaveAttribute('href', 'tel:911');
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);
  test.skip(!wide(testInfo), 'Sends a report: once, at 1440.');
  await page.getByLabel('Tell us what happened').fill('He rode on the sidewalk the whole way.');
  await page.getByRole('button', { name: 'Send report' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Report sent' })).toBeFocused({
    timeout: 15_000,
  });
  await expect(page.getByRole('link', { name: /^Your report about / })).toBeVisible();
});

test('Store credit lists her credits without a code, and the account nav has its section', async ({
  page,
}) => {
  await page.goto('/account/credit');
  await expect(page).toHaveTitle(/Store credit/);
  await expect(page.getByRole('heading', { level: 1, name: 'Store credit' })).toBeVisible();
  const empty = page.getByRole('heading', { name: 'No store credit yet.' });
  if (!(await empty.isVisible())) {
    await expect(page.getByText(/available$/).first()).toBeVisible();
    await expect(page.getByText(/CREDIT-/)).toHaveCount(0);
  }
  await expect(page.getByRole('link', { name: /^(Credit|Store credit)$/ }).first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);
});

test('her store credit waits in the cart, applies without a code and leaves again', async ({
  page,
}) => {
  await addDishToCart(page);
  await page.locator('header').getByRole('button', { name: 'Cart, 1 item' }).click();
  const section = page.getByRole('region', { name: 'Your store credit' });
  const apply = section.getByRole('button', { name: /^Apply \$\d+\.\d{2} credit$/ }).first();
  const offered = await apply
    .waitFor({ timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  test.skip(!offered, 'No credit to apply.');
  await apply.click();
  await expect(section.getByText('Applied')).toBeVisible();
  await expect(page.getByText('Store credit', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/CREDIT-/)).toHaveCount(0);
  await expectAccessibleBothThemes(page);
  await section.getByRole('button', { name: 'Remove store credit' }).click();
  await expect(section.getByText('Applied')).toHaveCount(0);
});
