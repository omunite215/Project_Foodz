import type { TestInfo } from '@playwright/test';
import { expectNoSidewaysScroll } from '../account/support';
import { expect, signInDemoAdmin, signInStaff, STAFF, test } from '../admin/support';
import { expectAccessibleBothThemes } from './support';

/*
 * The support queue (F10 design 3.1 to 3.5, 3.25, 3.26): the sidebar item, tabs, kinds and the
 * filters in the address, the table from lg and cards below, the demo admin's masked rows and
 * the kitchen's gate. Read-only: it asserts on case 502 (Refund · Late), which no other spec
 * changes, and on the queue's structure.
 */

const phone = (testInfo: TestInfo) => testInfo.project.name === 'support-375';

test('Morgan sees the queue in due order, filters it in the address and opens a case', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.support, '/admin/support');
  await expect(page).toHaveTitle('Support | Foodz Admin');
  if (!phone(testInfo)) {
    await expect(
      page.getByRole('link', { name: /^Support(, \d+ cases? needs? action)?/ }),
    ).toBeVisible();
  }
  const row502 = phone(testInfo)
    ? page.getByRole('listitem').filter({ hasText: 'Case 502' })
    : page.getByRole('row').filter({ hasText: 'Case 502' });
  await expect(row502).toBeVisible();
  await expect(row502.getByRole('link', { name: /Refund · Late/ })).toBeVisible();
  await expect(row502.getByText(/Due|Overdue|Paused/).first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);

  // Kinds and filters live in the address (design 3.3).
  if (phone(testInfo)) {
    await page.getByLabel('Kind').selectOption('about');
  } else {
    await page
      .getByRole('group', { name: 'Kind' })
      .getByRole('link', { name: /^About couriers/ })
      .click();
  }
  await expect(page).toHaveURL(/kind=about/);
  await expect(row502).toHaveCount(0);

  await page.getByRole('button', { name: /^Filters/ }).click();
  await expect(page.getByRole('heading', { name: 'Filters' })).toBeFocused();
  await page.getByLabel('Cash').check();
  await page.getByRole('button', { name: 'Show cases' }).click();
  await expect(page).toHaveURL(/paid=cash/);
  await expect(page.getByRole('button', { name: 'Remove filter: Cash' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page).not.toHaveURL(/paid=cash/);

  await page.goto('/admin/support');
  await page.waitForLoadState('networkidle');
  await row502.getByRole('link', { name: /Refund · Late/ }).click();
  await expect(page).toHaveURL(/\/admin\/support\/[0-9a-f-]{36}$/);
});

test('the demo admin reads real cases masked', async ({ page }) => {
  await signInDemoAdmin(page, '/admin/support');
  await expect(page).toHaveTitle('Support | Foodz Admin');
  await expect(
    page.getByText('Hidden for demo staff').filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(page.getByText(/Refund · Late/)).toHaveCount(0);
});

test('the kitchen gets the no-access page', async ({ page }) => {
  await signInStaff(page, STAFF.kitchen, '/admin/support');
  await expect(page.getByRole('heading', { level: 1, name: 'No access' })).toBeVisible();
  await expect(
    page.getByText("You don't have access to support cases. Ask an admin if you need it."),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Support' })).toHaveCount(0);
});
