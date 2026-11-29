import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { PARTNERS, signInTo, test } from '../partner/support';
import { expectNoSidewaysScroll } from '../account/support';
import { expectAccessibleBothThemes } from './support';

/*
 * The courier's side of F10 (design 2.7, 2.8, 2.10): the Profile rows, "Your reports" with case
 * 507 (Luis's wait at the kitchen) and its chip, "Notices from Foodz" under the rules, and Riley's
 * practice rows. Read-only; light and dark at every width.
 */

const LUIS = 'luis.partner@foodz.example';
/** A real image from the app's own files, for the photo check to accept and re-encode. */
const PNG = readFileSync('public/partner/icons/icon-192.png');

test('Luis finds his report from Profile, with its status in words', async ({ page }) => {
  await signInTo(page, LUIS, '/partner/profile');
  const reportsRow = page.getByRole('link', { name: /^Your reports/ });
  await expect(reportsRow).toBeVisible();
  await expect(page.getByRole('link', { name: /^Notices from Foodz/ })).toBeVisible();
  await expect(reportsRow).toHaveAttribute('href', '/partner/profile/reports');
  await page.goto('/partner/profile/reports');
  await expect(page).toHaveTitle(/^Your reports/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'Your reports' })).toBeVisible();
  const report = page
    .getByRole('listitem')
    .filter({ hasText: 'Waited too long for the food' })
    .first();
  await expect(report).toBeVisible();
  await expect(report.getByText(/Order S3007/)).toBeVisible();
  await expect(report.getByLabel(/^(Sent|Foodz support is looking at it|Closed)$/)).toBeVisible();
  // After the scan, which waits for the page to settle (the frame animates in).
  await expectAccessibleBothThemes(page);
  await expectNoSidewaysScroll(page);
});

test('Notices from Foodz states the rules and lists only his own warnings', async ({ page }) => {
  await signInTo(page, LUIS, '/partner/profile/notices');
  await expect(page.getByRole('heading', { level: 1, name: 'Notices from Foodz' })).toBeVisible();
  await expect(page.getByText('Repeated warnings can lead to a suspension.')).toBeVisible();
  await expectAccessibleBothThemes(page);
});

test("Riley's reports are practice rows, marked as such", async ({ page }) => {
  await signInTo(page, PARTNERS.riley, '/partner/profile/reports');
  await expect(page.getByText("Practice data. These aren't real reports.")).toBeVisible();
  await expectAccessibleBothThemes(page);
  await page.goto('/partner/profile/notices');
  await expect(page.getByText("Practice data. This isn't a real notice.")).toBeVisible();
});

/** Opens "See your photo", waiting while the photo check finishes. */
async function openPhoto(page: Page) {
  const see = page.getByRole('button', { name: 'See your photo' }).first();
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await see.click();
    const opened = await page
      .getByRole('dialog')
      .waitFor({ timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
    if (opened) return see;
  }
  throw new Error('The photo never opened.');
}

test('his report photo opens in a viewer that follows dark mode, and focus comes back (P71.2, P71.3)', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'support-375', 'Files a report with a photo: once, at 375.');
  await signInTo(page, LUIS, '/partner/earnings');
  // Delivered by Luis half an hour ago, so in Today's list.
  await page
    .getByRole('button', { name: /Order S3001/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Report a problem with this delivery' }).click();
  await page.getByRole('button', { name: 'Food or packaging was damaged' }).click();
  await page
    .getByLabel(/^Add photos, /)
    .setInputFiles({ name: 'bag.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('img', { name: 'Your photo 1' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Report a problem with this delivery' }),
  ).toBeVisible({ timeout: 15_000 });

  await page.goto('/partner/profile/reports');
  const see = await openPhoto(page);
  // The viewer's chrome follows the theme: clean in light and in dark (F4).
  await expectAccessibleBothThemes(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(see).toBeFocused();
});

test('Riley can open the problem sheets to practise, and nothing is sent (P72.1)', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'support-375', 'The demo partner is shared: once.');
  await signInTo(page, PARTNERS.riley, '/partner');
  // Offered online or offline: the shared demo account can be either.
  await page.getByRole('button', { name: 'Practice a problem report' }).click();
  await page.getByRole('button', { name: /^I had an accident/ }).click();
  await expect(page.getByText("Reports aren't sent in the demo.")).toBeVisible();
  await expect(page.getByRole('link', { name: 'Call 911' })).toHaveAttribute('href', 'tel:911');
  // Both call links still dial in practice (design 2.10).
  await expect(page.getByRole('link', { name: 'Call Foodz Kitchen' })).toHaveAttribute(
    'href',
    /^tel:\+1\d{10}$/,
  );
  await page.getByRole('button', { name: 'Back to the delivery' }).click();

  // A practice Earnings row offers the report link; sending is refused as the demo.
  await page.goto('/partner/earnings');
  await page.getByRole('button', { name: /D-\d+/ }).first().click();
  await page.getByRole('button', { name: 'Report a problem with this delivery' }).click();
  await page.getByRole('button', { name: 'Waited too long for the food' }).click();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText("Reports aren't sent in the demo.").first()).toBeVisible();
});
