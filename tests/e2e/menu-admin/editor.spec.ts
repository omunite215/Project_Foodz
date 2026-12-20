import { expectNoSidewaysScroll } from '../account/support';
import { expectNoAxeViolations, STAFF } from '../admin/support';
import { expect, hydrated, openDish, signInStaff, test } from './support';

/*
 * F12.5's dish editor before any save (design 3, A123 to A131): a new dish's own checks with the
 * error summary and focus on the first problem, the address following the name, a saved dish's
 * header in words, and the price an editor can't change. At 375, 1024 and 1440, with axe.
 */

test("a new dish names what's missing before anything is saved", async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/menu/new');
  await hydrated(page);
  await expect(page).toHaveTitle('New dish | Foodz Admin');
  await expect(page.getByRole('heading', { level: 1, name: 'New dish' })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectNoAxeViolations(page);

  await page.getByRole('button', { name: 'Save draft' }).click();
  const summary = page.getByRole('heading', { name: /^Fix \d+ things to save$/ });
  await expect(summary).toBeVisible();
  // Focus goes to the first problem: the name.
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await expectNoAxeViolations(page);

  // The address follows the name until it's edited.
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Garlic Noodles');
  await expect(page.getByRole('textbox', { name: /^Address/ })).toHaveValue('garlic-noodles');

  // Vegan ticks Vegetarian too, and the description is checked against the tags.
  await page
    .getByRole('textbox', { name: 'Description' })
    .fill('Wheat noodles tossed with garlic, pork and greens.');
  await page.getByRole('checkbox', { name: 'Vegan', exact: true }).check();
  await expect(page.getByRole('checkbox', { name: 'Vegetarian', exact: true })).toBeChecked();
  await expect(
    page.getByText('The description mentions pork. Check Vegan is right.'),
  ).toBeVisible();
});

test('a saved dish says its state in words', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/menu?tab=hidden');
  await hydrated(page);
  await openDish(page, testInfo, 'Mango Sticky Rice');
  await expect(page).toHaveTitle('Mango Sticky Rice | Foodz Admin');
  // Hidden and sold out, both in words beside the chips.
  await expect(page.getByText(/Hidden since/).first()).toBeVisible();
  // The price has been on the menu: an editor asks an admin.
  await expect(page.getByText('Ask an admin to change the price.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /^Price/ })).toHaveCount(0);
  // The address can't change once a dish has been on the menu.
  await expect(page.getByRole('textbox', { name: /^Address/ })).toHaveAttribute('readonly', '');
  // Nothing typed, nothing to save.
  await expect(page.getByText('No changes to save.')).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectNoAxeViolations(page);
});

test("a draft's address and price are still the form's", async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/menu?tab=drafts');
  await hydrated(page);
  await page.getByRole('link', { name: 'Copy of Kimchi', exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Copy of Kimchi' })).toBeVisible();
  await hydrated(page);
  await expect(page.getByRole('textbox', { name: /^Address/ })).not.toHaveAttribute('readonly', '');
  await expect(page.getByRole('textbox', { name: /^Price/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save and put on the menu' })).toBeVisible();

  // Leaving with unsaved changes asks first.
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Copy of Kimchi, spicier');
  await page.getByRole('link', { name: 'Back to the menu' }).click();
  const leave = page.getByRole('alertdialog', { name: 'Leave without saving?' });
  await expect(leave).toBeVisible();
  await leave.getByRole('button', { name: 'Stay' }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
    'Copy of Kimchi, spicier',
  );
});
