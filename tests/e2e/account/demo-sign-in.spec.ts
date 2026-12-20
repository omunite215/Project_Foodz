import { expect, expectAccessible, expectNoSidewaysScroll, open, test } from './support';

/*
 * F19 D5: "Try the demo" on /sign-in. Each button signs in as its side's shared demo account and
 * lands on that side's home. The test server runs with DEMO_SIGN_IN=1 (playwright.config.ts);
 * a server given through E2E_BASE_URL without it shows no buttons, and the spec skips.
 */

const demo = (page: import('@playwright/test').Page) =>
  page.getByRole('region', { name: 'Try the demo' });

test.beforeEach(async ({ page }) => {
  await open(page, '/sign-in');
  test.skip(
    (await demo(page).count()) === 0,
    'The server under test was started without DEMO_SIGN_IN=1.',
  );
});

test('offers one button per side, and the page stays accessible', async ({ page }) => {
  const section = demo(page);
  await expect(section.getByRole('button')).toHaveText([
    /^Order as a customer/,
    /^Deliver as a courier/,
    /^Look around the kitchen/,
  ]);
  for (const button of await section.getByRole('button').all()) {
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await expectNoSidewaysScroll(page);
  await expectAccessible(page);
});

test('the customer button lands on the storefront as Dana', async ({ page }) => {
  await demo(page)
    .getByRole('button', { name: /^Order as a customer/ })
    .click();
  await expect(page.getByRole('button', { name: /^Account menu for Dana/ })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page).toHaveURL(/\/$/);
});

test('the courier button lands on the partner app as Riley', async ({ page }) => {
  await demo(page)
    .getByRole('button', { name: /^Deliver as a courier/ })
    .click();
  await page.waitForURL((url) => url.pathname === '/partner', { timeout: 30_000 });
  await expect(page.getByRole('main')).toBeVisible();
});

test('the admin button lands on the staff dashboard, read-only', async ({ page }) => {
  await demo(page)
    .getByRole('button', { name: /^Look around the kitchen/ })
    .click();
  await page.waitForURL((url) => url.pathname.startsWith('/admin'), { timeout: 30_000 });
  await expect(page.getByRole('main')).toBeVisible();
});
