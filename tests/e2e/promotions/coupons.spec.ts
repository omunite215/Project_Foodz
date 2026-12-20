import type { Locator } from '@playwright/test';
import { expectNoSidewaysScroll, open } from '../account/support';
import { STAFF } from '../admin/support';
import { expectAccessibleBothThemes } from '../support/support';
import { expect, isPhone, itemFor, signInStaff, test } from './support';

/*
 * F12's coupon screens for support, read-only (design 5, 6, 7): the list by status in the
 * address, a code found typed loosely, the coupon's terms without inputs, its Uses with the
 * figures and customers, its History, and the Store credit tab with last fours only. At 375, 1024
 * and 1440, with axe in both colour schemes.
 */

test('Morgan finds KBBQ5, reads its terms, uses and history, and changes nothing', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.support, '/admin/coupons');
  await expect(page).toHaveTitle('Coupons | Foodz Admin');
  await expect(
    page.getByText('You can look up codes and their uses. Only an admin can change them.'),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'New coupon' })).toHaveCount(0);
  if (!isPhone(testInfo)) {
    await expect(page.getByRole('link', { name: /^On, \d+ coupons?$/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // Store credit's count is true whatever tab is open (design 5.2).
    await expect(
      page.getByRole('link', { name: /^Store credit, [1-9]\d* credits?$/ }),
    ).toBeVisible();
  }
  // Support has no row menus (A118.2).
  await expect(page.getByRole('button', { name: /^More actions for/ })).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);

  await page.getByLabel('Search code or description').fill('kbbq 5');
  await expect(page).toHaveURL(/q=kbbq/);
  const kbbq = itemFor(page, testInfo, 'KBBQ5');
  await expect(kbbq).toBeVisible();
  await kbbq.getByRole('link', { name: 'KBBQ5' }).click();

  await expect(page).toHaveTitle('KBBQ5 | Foodz Admin');
  await expect(page.getByRole('heading', { level: 1, name: 'KBBQ5' })).toBeVisible();
  await expect(
    page.getByText('Support can look up codes and their uses. Only an admin can change them.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Switch off' })).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  // F3's own rows for KBBQ5's saved terms, start kept (design 6.3, A112.2).
  const sees = page.getByRole('complementary', { name: 'What customers see' });
  await expect(sees).toBeVisible();
  await expect(sees.getByText('Promo · KBBQ5 −$5.00')).toBeVisible();
  await expect(sees.getByRole('heading', { name: "When it doesn't apply" })).toBeVisible();
  await expect(sees.getByText(/^KBBQ5 needs \$25\.00 of Korean dishes\./)).toBeVisible();
  // The cart row's own countdown, and an example cart that names its cuisine.
  await expect(sees.getByText(/^Ends in \d+ (days?|h|min)$/)).toBeVisible();
  await expect(sees.getByText(/^Ends [A-Z][a-z]{2}, /)).toHaveCount(0);
  await expect(
    sees.getByText('For example, a cart with $12.50 of Korean dishes.', { exact: true }),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);

  const sections = page.getByRole('navigation', { name: 'Coupon sections' });
  await sections.getByRole('link', { name: 'Uses' }).click();
  await expect(page).toHaveURL(/view=uses/);
  await expect(page).toHaveTitle('KBBQ5 uses | Foodz Admin');
  // The section link gives focus to its panel's heading (F11 2.1).
  await expect(page.getByRole('heading', { level: 2, name: 'Uses' })).toBeFocused();
  await expect(page.getByText('Gave away')).toBeVisible();
  await expect(page.getByText("Refunds aren't subtracted.")).toBeVisible();
  await expect(
    page
      .getByText(/^Used$|Used ·|Given back/)
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  // Never an email or a phone number (A115.6).
  await expect(page.getByText(/@foodz\.example/)).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);

  await sections.getByRole('link', { name: 'History' }).click();
  await expect(page).toHaveTitle('KBBQ5 history | Foodz Admin');
  await expect(page.getByRole('heading', { level: 2, name: 'History' })).toBeFocused();
});

/** Where an element's text starts, whatever box it sits in. */
const textTop = (link: Locator) =>
  link.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().top;
  });

test('store credit is read-only, with last fours only', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.support, '/admin/coupons?tab=credit');
  await expect(
    page.getByText('Store credit is read-only here. To remove a credit, open its case or order.'),
  ).toBeVisible();
  // A store credit's code is never shown beyond its last four (A116.1).
  await expect(page.getByText(/CREDIT-[A-Z0-9]{5,}/)).toHaveCount(0);
  // The table as 5.7 has it: the customer links to their account, "Open case …" ends the row,
  // and every cell starts on the row's first line.
  const withCase = page
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: /^Open case \d+$/ }) });
  if (!isPhone(testInfo) && (await withCase.count()) > 0) {
    const row = withCase.first();
    const cells = row.getByRole('cell');
    await expect(cells.last().getByRole('link', { name: /^Open case \d+$/ })).toBeVisible();
    await expect(cells.last()).not.toContainText('••••');
    const customer = cells.first().getByRole('link');
    await expect(customer).toHaveAttribute('href', /^\/admin\/users\//);
    await expect(customer).toHaveCSS('text-decoration-line', 'underline');
    const from = cells.nth(3).getByRole('link').first();
    expect(Math.abs((await textTop(from)) - (await textTop(customer)))).toBeLessThan(3);
  }
  await expect(page.getByRole('button', { name: 'Filters' })).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);
});

test('filters live in the address and a chip removes one', async ({ page }) => {
  await signInStaff(page, STAFF.support, '/admin/coupons');
  await page.getByRole('button', { name: 'Filters' }).click();
  await expect(page.getByRole('heading', { name: 'Filters' })).toBeFocused();
  await page.getByLabel('First order only').check();
  await page.getByRole('button', { name: 'Show coupons' }).click();
  await expect(page).toHaveURL(/first=1/);
  await expect(page.getByText('FIRSTBITE').filter({ visible: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Remove filter: First order only' }).click();
  await expect(page).not.toHaveURL(/first=1/);
  await open(page, '/admin/coupons?tab=ended');
  await expect(page.getByText('SUMMER25').filter({ visible: true }).first()).toBeVisible();
});
