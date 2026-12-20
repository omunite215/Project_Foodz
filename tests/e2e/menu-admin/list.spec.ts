import { expectNoSidewaysScroll, open } from '../account/support';
import { expectNoAxeViolations, STAFF } from '../admin/support';
import { dishItem, expect, hydrated, isPhone, signInStaff, test } from './support';

/*
 * F12.5's menu list, read-only (design 1, A121, A122): the tabs and their counts, the problems
 * line, each dish's state in words, search and filters kept in the address, and the empty and
 * no-match states. At 375, 1024 and 1440, with axe.
 */

test('Taylor reads the menu by state, with what needs fixing', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/menu');
  await expect(page).toHaveTitle('Menu | Foodz Admin');
  await expect(page.getByRole('heading', { level: 1, name: 'Menu' })).toBeVisible();
  if (!isPhone(testInfo)) {
    await expect(page.getByRole('link', { name: 'Menu', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  }
  // The first tab is current, named with its count (A140.2); phones pick the tab from a menu.
  if (isPhone(testInfo)) {
    await expect(
      page.getByRole('button', { name: /^Dish state: On the menu, \d+ dish(es)?$/ }),
    ).toBeVisible();
  } else {
    await expect(page.getByRole('link', { name: /^On the menu, \d+ dish(es)?$/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('link', { name: /^Sold out today, \d+ dish(es)?$/ })).toBeVisible();
  }
  // Naengmyeon has been sold out for days: on the menu, sold out in words, not by colour alone.
  const naengmyeon = dishItem(page, testInfo, 'Naengmyeon');
  await expect(naengmyeon).toBeVisible();
  await expect(naengmyeon.getByText(/Sold out since/).first()).toBeAttached();
  // The problems line links to its filter (A121.4).
  const problems = page.getByRole('region', { name: 'On the menu:' });
  await expect(
    problems.getByRole('link', { name: /sold out for|since before today/ }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'New dish' })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectNoAxeViolations(page);
});

test('each tab holds its own dishes', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/menu?tab=hidden');
  const mango = dishItem(page, testInfo, 'Mango Sticky Rice');
  await expect(mango).toBeVisible();
  await expect(mango.getByText('Hidden', { exact: true }).first()).toBeAttached();
  await expectNoAxeViolations(page);

  await open(page, '/admin/menu?tab=drafts');
  await hydrated(page);
  await expect(dishItem(page, testInfo, 'Copy of Kimchi')).toBeVisible();
  await expect(dishItem(page, testInfo, 'Naengmyeon')).toHaveCount(0);

  // Sold out today starts with the dish sold out longest.
  await open(page, '/admin/menu?tab=soldout');
  await hydrated(page);
  await expect(page.getByLabel('Sort by')).toHaveValue('sold-out-longest');
  await expect(dishItem(page, testInfo, 'Naengmyeon')).toBeVisible();
  await expectNoAxeViolations(page);
});

test('search and filters live in the address', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/menu');
  await page.getByLabel('Search name, address or description').fill('mango sticky');
  await expect(page).toHaveURL(/q=mango(\+|%20)sticky/);
  // It's hidden, so On the menu has no match, and says where it is.
  await expect(
    page.getByRole('heading', {
      name: /No dish on the menu matches "mango sticky"\. 1 hidden dish does\./,
    }),
  ).toBeVisible();
  await expect(dishItem(page, testInfo, 'Mango Sticky Rice')).toHaveCount(0);
  await expectNoAxeViolations(page);

  await open(page, '/admin/menu?tab=all&q=mango%20sticky');
  await hydrated(page);
  await expect(dishItem(page, testInfo, 'Mango Sticky Rice')).toBeVisible();

  // A filter read from the address shows in its control, and clears.
  await open(page, '/admin/menu?cuisine=thai');
  await hydrated(page);
  await expect(page.getByLabel('Category')).toHaveValue('THAI');
  await expect(dishItem(page, testInfo, 'Naengmyeon')).toHaveCount(0);
  await page.getByLabel('Category').selectOption('all');
  await expect(page).toHaveURL(/\/admin\/menu$/);
  await expect(dishItem(page, testInfo, 'Naengmyeon')).toBeVisible();
});
