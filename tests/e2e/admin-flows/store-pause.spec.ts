import type { Page } from '@playwright/test';
import {
  addToCart,
  choose,
  confirmedCustomer,
  openCheckout,
  payButton,
  pickAddress,
} from '../checkout-support';
import { expectNoAxeViolations, SAMPLE_PASSWORD } from '../admin/support';
import { expect, hydrated, signInAdmin, skipWithoutAdmin, test } from '../promotions/support';

/*
 * F18 store settings and the pause, end to end: an admin saves the opening hours (open all day,
 * so the rest can run at any hour) and they hold after a reload; pauses new orders from the
 * board; the storefront's pill says so and checkout refuses with the paused words; Resume; then
 * the hours go back. Changes the store for good, so it runs in the admin-flows projects.
 */

test.describe.configure({ mode: 'serial', timeout: 240_000 });

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

type DayHours = { closed: boolean; open: string; close: string };

const day = (page: Page, name: string) => page.getByRole('group', { name, exact: true });

async function readHours(page: Page): Promise<DayHours[]> {
  const hours: DayHours[] = [];
  for (const name of DAYS) {
    const row = day(page, name);
    const closed = await row.getByRole('checkbox', { name: 'Closed' }).isChecked();
    hours.push(
      closed
        ? { closed, open: '11:00', close: '22:00' }
        : {
            closed,
            open: await page.getByLabel(`${name} opens`).inputValue(),
            close: await page.getByLabel(`${name} closes`).inputValue(),
          },
    );
  }
  return hours;
}

async function setHours(page: Page, hours: DayHours[]) {
  // Edits made before the page hydrates are lost to React's first render.
  await hydrated(page);
  for (const [index, name] of DAYS.entries()) {
    const want = hours[index];
    if (!want) continue;
    const box = day(page, name).getByRole('checkbox', { name: 'Closed' });
    if ((await box.isChecked()) !== want.closed) await box.click();
    if (!want.closed) {
      await page.getByLabel(`${name} opens`).selectOption(want.open);
      await expect(page.getByLabel(`${name} opens`)).toHaveValue(want.open);
      await page.getByLabel(`${name} closes`).selectOption(want.close);
      await expect(page.getByLabel(`${name} closes`)).toHaveValue(want.close);
    }
  }
}

/** Reviews and saves the opening hours; the strip says so. */
async function saveHours(page: Page) {
  const section = page.getByRole('region', { name: 'Opening hours' });
  await section.getByRole('button', { name: 'Review changes' }).click();
  const review = page.getByRole('dialog', { name: 'Review the opening hours' });
  await expect(review).toBeVisible();
  const save = review.getByRole('button', { name: 'Save change' });
  if ((await save.count()) === 0) {
    // Nothing changed: close the review.
    await review.getByRole('button', { name: 'Close' }).click();
    return;
  }
  await save.click();
  await expect(
    page.locator('#main').getByText('Saved. The new opening hours apply now.'),
  ).toBeVisible({
    timeout: 20_000,
  });
}

test('an admin saves the hours, pauses new orders, checkout refuses, then resumes', async ({
  page,
  browser,
}) => {
  test.skip(!SAMPLE_PASSWORD, 'Needs the sample password (E2E_SEED_OUTPUT).');
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/settings');
  const before = await readHours(page);

  // Settings: open every day, all day; it holds after a reload.
  await setHours(
    page,
    DAYS.map(() => ({ closed: false, open: '00:00', close: '23:45' })),
  );
  await saveHours(page);
  await page.reload();
  await expect(page.getByLabel('Monday opens')).toHaveValue('00:00');
  await expect(page.getByLabel('Sunday closes')).toHaveValue('23:45');

  // The board: pause for 15 minutes.
  await page.goto('/admin/orders');
  await hydrated(page);
  const banner = page.locator('[data-banner="paused"]');
  // A run that stopped early can leave a pause behind: resume it first.
  if ((await banner.count()) > 0) {
    await banner.getByRole('button', { name: 'Resume new orders' }).click();
    await expect(banner).toHaveCount(0, { timeout: 20_000 });
  }
  await page.getByRole('button', { name: 'Pause new orders' }).click();
  const dialog = page.getByRole('dialog', { name: 'Pause new orders?' });
  await expect(dialog).toBeVisible();
  await expectNoAxeViolations(page);
  await dialog.getByRole('button', { name: '15 minutes' }).click();
  await expect(dialog).toBeHidden();
  await expect(banner).toContainText(/New orders are paused until \d{1,2}:\d{2} (am|pm)\./);
  await expect(page.getByRole('button', { name: 'Pause new orders' })).toHaveCount(0);

  // The storefront says so, and checkout refuses with the paused words.
  const shop = await browser.newContext();
  const customer = await shop.newPage();
  try {
    await confirmedCustomer(customer);
    await customer.goto('/menu');
    await expect(
      customer.getByText(/^New orders paused · back at \d{1,2}:\d{2} (am|pm)$/),
    ).toBeVisible({
      timeout: 20_000,
    });
    await addToCart(customer, 'gimbap');
    await openCheckout(customer);
    await customer.getByRole('button', { name: 'Add a new address' }).click();
    const address = customer.getByRole('dialog', { name: 'Add an address' });
    await pickAddress(address, '1 Faneuil Hall Square Boston', /Boston/);
    await expect(address.locator('#delivery-result')).toHaveText(/^We deliver here/, {
      timeout: 20_000,
    });
    await address.getByRole('button', { name: 'Save address' }).click();
    await expect(address).toBeHidden({ timeout: 20_000 });
    const phone = customer.getByLabel('Phone number');
    await phone.fill('(617) 555-0142');
    await phone.blur();
    await choose(customer, /^Cash on delivery/);
    await expect(payButton(customer)).toHaveText(/^Place order/, { timeout: 20_000 });
    await payButton(customer).click();
    await expect(customer.getByText(/We've paused new orders until/).first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(customer).toHaveURL(/\/checkout/);
  } finally {
    await shop.close();
  }

  // Resume from the banner; the board can pause again.
  await banner.getByRole('button', { name: 'Resume new orders' }).click();
  await expect(banner).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Pause new orders' })).toBeVisible();

  // The hours go back as they were.
  await page.goto('/admin/settings');
  await setHours(page, before);
  await saveHours(page);
});
