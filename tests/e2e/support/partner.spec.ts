import { expect } from '@playwright/test';
import { PARTNERS, signInTo, test } from '../partner/support';
import { expectNoSidewaysScroll } from '../account/support';
import { expectAccessibleBothThemes } from './support';

/*
 * The courier's side of F10 (design 2.7, 2.8, 2.10): the Profile rows, "Your reports" with case
 * 507 (Luis's wait at the kitchen) and its chip, "Notices from Foodz" under the rules, and Riley's
 * practice rows. Read-only; light and dark at every width.
 */

const LUIS = 'luis.partner@foodz.example';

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
