import type { Page, TestInfo } from '@playwright/test';
import { signInAdmin, skipWithoutAdmin } from '../promotions/support';
import {
  expect,
  expectNoAxeViolations,
  isPhone,
  SAMPLE_PASSWORD,
  signInDemoAdmin,
  signInStaff,
  STAFF,
  test,
} from './support';

/*
 * F18's two ADMIN screens, read only: the audit log (filters, the entry drawer with network
 * details for a real admin), the no-access page for SUPPORT and the kitchen, the demo admin's
 * demo-visible entries with real names hidden; the store settings as ADMIN and read-only for the
 * demo admin. Axe on each at 375 and 1440 (the admin-375 and admin-1440 projects).
 */

test.describe.configure({ mode: 'serial' });

test.beforeEach(() => {
  test.skip(!SAMPLE_PASSWORD, 'Needs the sample password (E2E_SEED_OUTPUT).');
});

/** The list's entries: table rows from `lg`, cards below. */
const entryButtons = (page: Page, testInfo: TestInfo) =>
  (isPhone(testInfo) ? page.locator('main ul > li') : page.locator('main tbody tr'))
    .filter({ visible: true })
    .getByRole('button');

test('an admin filters the audit log, opens an entry and sees its network details', async ({
  page,
}, testInfo) => {
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/audit');
  await expect(page).toHaveTitle('Audit log | Foodz Admin');
  await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
  await expect(page.getByText(/^(Over )?[\d,]+ entr(y|ies)$/)).toBeVisible();
  await expect(page.getByText(/^We keep entries for 13 months/)).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByLabel('Category').selectOption('sign-in');
  await expect(page).toHaveURL(/\/admin\/audit\?category=sign-in$/);
  await expect(
    page.getByRole('button', { name: 'Remove filter: Sign-in and security' }),
  ).toBeVisible();
  const signedIn = entryButtons(page, testInfo).filter({ hasText: /^Foodz Admin signed in\.$/ });
  await expect(signedIn.first()).toBeVisible({ timeout: 20_000 });

  await signedIn.first().click();
  const drawer = page.getByRole('dialog', { name: /^Entry \d+$/ });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('Foodz Admin signed in.', { exact: true })).toBeVisible();
  await expect(drawer.getByRole('heading', { name: 'Network details' })).toBeVisible();
  await expect(drawer.getByRole('term').filter({ hasText: 'Address' })).toBeVisible();
  await expect(drawer.getByRole('term').filter({ hasText: 'Device' })).toBeVisible();
  await expectNoAxeViolations(page);
  await drawer.getByRole('button', { name: 'Close' }).click();
  await expect(drawer).toBeHidden();
  await expect(signedIn.first()).toBeFocused();

  // Clearing the chip goes back to every category.
  await page.getByRole('button', { name: 'Remove filter: Sign-in and security' }).click();
  await expect(page).toHaveURL(/\/admin\/audit$/);
});

for (const [label, email] of [
  ['SUPPORT', STAFF.support],
  ['the kitchen', STAFF.kitchen],
] as const) {
  test(`${label} gets the no-access page, with no entries and no network details`, async ({
    page,
  }) => {
    await signInStaff(page, email, '/admin/audit');
    await expect(
      page.getByRole('heading', { level: 1, name: "You don't have access to this page" }),
    ).toBeVisible();
    await expect(
      page.getByText('Only an admin can open this page. Ask one if you need it.'),
    ).toBeVisible();
    await expect(page.getByText('Network details')).toHaveCount(0);
    await expect(page.getByText(/signed in\.$/)).toHaveCount(0);
    await expectNoAxeViolations(page);
  });
}

test('the demo admin reads demo and sample entries only, with no network details', async ({
  page,
}, testInfo) => {
  await signInDemoAdmin(page, '/admin/audit');
  await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
  const entries = entryButtons(page, testInfo);
  await expect(entries.first()).toBeVisible({ timeout: 20_000 });
  // The seeded real admin signed in before this test: never shown, by name or at all.
  await expect(page.locator('main').getByText('Foodz Admin')).toHaveCount(0);
  await expect(entries.filter({ hasText: /^Demo Admin signed in\.$/ }).first()).toBeVisible();
  await expectNoAxeViolations(page);

  await entries.first().click();
  const drawer = page.getByRole('dialog', { name: /^Entry \d+$/ });
  await expect(drawer.getByRole('term').filter({ hasText: 'When' })).toBeVisible();
  await expect(drawer.getByText('Network details')).toHaveCount(0);
});

test('an admin sees every store setting and the orders card', async ({ page }) => {
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/settings');
  await expect(page).toHaveTitle('Store settings | Foodz Admin');
  for (const name of ['Kitchen', 'Delivery', 'Tax', 'Opening hours']) {
    await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('heading', { level: 2, name: 'Orders right now' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review changes' })).toHaveCount(4);
  await expect(page.getByLabel('Kitchen name')).toBeEditable();
  await expectNoAxeViolations(page);
});

test('the demo admin reads the store settings and can change nothing', async ({ page }) => {
  await signInDemoAdmin(page, '/admin/settings');
  await expect(
    page.getByText('You can see every setting. Changes are read-only in the demo.'),
  ).toBeVisible();
  await expect(page.getByLabel('Kitchen name')).toBeDisabled();
  await expect(page.getByLabel('Tax rate (%)')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Review changes' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /minutes|Until closing|Resume/ })).toHaveCount(0);
  await expectNoAxeViolations(page);
});
