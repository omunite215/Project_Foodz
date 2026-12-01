import { execSync } from 'node:child_process';
import { liveRegion } from '../account/support';
import { STAFF } from '../admin/support';
import { expectAccessibleBothThemes } from '../support/support';
import {
  expect,
  itemFor,
  signInAdmin,
  signInStaff,
  skipWithoutAdmin,
  test,
} from '../promotions/support';

/*
 * F12's quick actions and saves (design 3, 2.12, 6.4, 6.5), on seed:promotions fixtures only
 * (reseeded first): Taylor pauses a live campaign from the list and undoes it inside the 10
 * seconds; Taylor saves a new draft and deletes it; Daniel switches a code off and undoes it;
 * Daniel creates a coupon through the review and deletes it. At 1440, then at 375.
 */

// One at a time, from the fixtures as seeded: each width starts from the same campaigns and codes.
test.describe.configure({ mode: 'serial' });
test.beforeAll(() => {
  execSync('npm run seed:promotions', { stdio: 'ignore', env: process.env, timeout: 150_000 });
});

test('Taylor pauses First 100 orders from the list and undoes it', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=First');
  const row = itemFor(page, testInfo, 'First 100 orders');
  await row.getByRole('button', { name: 'More actions for First 100 orders' }).click();
  await page.getByRole('menuitem', { name: 'Pause' }).click();

  // The answer first, then the notice with its Undo (design 3.1, 3.2).
  await expect(row.getByText('Paused', { exact: true })).toBeVisible();
  await expect(liveRegion(page)).toContainText('First 100 orders is paused.');
  await expect(
    page.getByRole('button', { name: 'Undo pausing First 100 orders' }).first(),
  ).toBeVisible();

  // The inline Undo, right after the control that acted, from the keyboard, inside its 10
  // seconds (the notice may sit over the row's last column on a short list).
  await row.getByRole('button', { name: 'Undo pausing First 100 orders' }).press('Enter');
  await expect(liveRegion(page)).toContainText('First 100 orders is live again.');
  await expect(row.getByText('Live', { exact: true })).toBeVisible();
  await expectAccessibleBothThemes(page);
});

test('Taylor saves a new Home draft, then deletes it', async ({ page }) => {
  const title = `Spring picnic ${Date.now() % 100000}`;
  await signInStaff(page, STAFF.editor, '/admin/campaigns/new');
  await page.getByText('Home carousel', { exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Subtitle (optional)').fill('Picnic boxes for two.');
  await page.getByRole('button', { name: 'Save draft' }).click();

  await expect(page).toHaveURL(/\/admin\/campaigns\/[0-9a-f-]{36}$/);
  await expect(liveRegion(page)).toContainText('Saved as a draft.');
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

  await page.getByRole('button', { name: 'Delete draft' }).click();
  const dialog = page.getByRole('dialog', { name: `Delete the draft ${title}?` });
  await expect(dialog.getByText("This can't be undone.")).toBeVisible();
  await expectAccessibleBothThemes(page);
  await dialog.getByRole('button', { name: 'Delete draft' }).click();
  await expect(page).toHaveURL(/\/admin\/campaigns\?tab=drafts$/);
  await expect(liveRegion(page)).toContainText(`${title} is deleted.`);
});

test('Daniel switches LASTONE off, reads what happens, and undoes it', async ({
  page,
}, testInfo) => {
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/coupons?q=LASTONE');
  const row = itemFor(page, testInfo, 'LASTONE');
  await row.getByRole('button', { name: 'More actions for LASTONE' }).click();
  await page.getByRole('menuitem', { name: 'Switch off…' }).click();

  const dialog = page.getByRole('dialog', { name: 'Switch off LASTONE?' });
  await expect(dialog.getByText(/Customers who try LASTONE will read/)).toBeVisible();
  await expectAccessibleBothThemes(page);
  await dialog.getByRole('button', { name: 'Switch off' }).click();
  await expect(liveRegion(page)).toContainText('LASTONE is off.');
  await expect(row.getByText('Off', { exact: true })).toBeVisible();

  await row.getByRole('button', { name: 'Undo switching off LASTONE' }).press('Enter');
  await expect(liveRegion(page)).toContainText('LASTONE is on again.');
});

test('Daniel creates a coupon through the review, then deletes it', async ({ page }) => {
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/coupons/new');
  await expect(page.getByRole('heading', { level: 1, name: 'New coupon' })).toBeVisible();

  // The schema's own words, before anything is sent.
  await page.getByRole('button', { name: 'Create coupon' }).click();
  await expect(
    page.getByRole('link', { name: /^What customers read: Write what customers read\.$/ }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Make one up' }).click();
  await expect(page.getByRole('textbox', { name: 'Code', exact: true })).toHaveValue(
    /^[A-Z2-9]{8}$/,
  );
  const code = await page.getByRole('textbox', { name: 'Code', exact: true }).inputValue();
  await page.getByRole('textbox', { name: 'What customers read' }).fill('$3 off any order');
  await page.getByText('$ off the food', { exact: true }).click();
  await page.getByLabel('Amount off').fill('3');
  await page.getByLabel('Uses in total').fill('10');
  await page.getByRole('button', { name: 'Create coupon' }).click();

  const review = page.getByRole('dialog', { name: `Create ${code}?` });
  await expect(review.getByText('What changes')).toBeVisible();
  await expectAccessibleBothThemes(page);
  await review.getByRole('button', { name: 'Create coupon' }).click();
  await expect(page).toHaveURL(/\/admin\/coupons\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: code })).toBeVisible();
  await expect(liveRegion(page)).toContainText(`${code} is created.`);

  // Never used and never advertised: it can be deleted.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const remove = page.getByRole('dialog', { name: `Delete ${code}?` });
  await remove.getByRole('button', { name: 'Delete coupon' }).click();
  await expect(page).toHaveURL(/\/admin\/coupons$/);
  await expect(liveRegion(page)).toContainText(`${code} is deleted.`);
});
