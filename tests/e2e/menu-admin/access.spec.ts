import { open } from '../account/support';
import { expectNoAxeViolations, signInDemoAdmin, STAFF } from '../admin/support';
import { dishItem, expect, hydrated, isPhone, openDish, signInStaff, test } from './support';

/*
 * F12.5's permissions (A139): the kitchen and support get the gate with no dish data, the demo
 * admin reads everything with every change drawn disabled, and an unknown dish is "Dish not
 * found". At 375, 1024 and 1440, with axe.
 */

test('the kitchen gets the gate, pointed at the board', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.kitchen, '/admin/menu');
  await hydrated(page);
  await expect(
    page.getByRole('heading', { name: "You don't have access to this page" }),
  ).toBeVisible();
  await expect(page.getByText(/Mark dishes sold out with the Sold out button/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to the board' })).toBeVisible();
  await expect(page.getByText('Naengmyeon')).toHaveCount(0);
  if (!isPhone(testInfo)) {
    await expect(page.getByRole('link', { name: 'Menu', exact: true })).toHaveCount(0);
  }
  await expectNoAxeViolations(page);
});

test('support gets the gate on a dish address too', async ({ page }) => {
  await signInStaff(page, STAFF.support, '/admin/menu/new');
  await hydrated(page);
  await expect(
    page.getByRole('heading', { name: "You don't have access to this page" }),
  ).toBeVisible();
  await expect(page.getByText(/Ask an admin if you need it/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
});

test('the demo admin reads the menu with every change disabled', async ({ page }, testInfo) => {
  await signInDemoAdmin(page, '/admin/menu');
  await hydrated(page);
  await expect(dishItem(page, testInfo, 'Naengmyeon')).toBeVisible();
  await expect(page.getByRole('link', { name: 'New dish' })).toHaveCount(0);
  await openDish(page, testInfo, 'Naengmyeon');
  await expect(page.getByText('Read-only in the demo').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Save/ })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveAttribute(
    'readonly',
    '',
  );
  await expectNoAxeViolations(page);
});

test('an unknown dish is not found', async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/menu');
  await open(page, '/admin/menu/00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('heading', { name: 'Dish not found' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to the menu' })).toBeVisible();
  await expectNoAxeViolations(page);
});
