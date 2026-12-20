import { expect, test } from '@playwright/test';
import { expectAccessible, expectNoSidewaysScroll, open } from '../storefront/support';

/*
 * F19 H6: the site's error pages. An address the server can't read gets a 400 inside the
 * storefront's frame (not the framework's bare 500), an address that doesn't exist the 404, and a
 * page that fails while it renders the illustrated 500 with "Try again", "Go home" and a
 * reference. The failing page exists only on a test server (E2E_ERROR_ROUTE=1, set by
 * playwright.config.ts); a server started without it shows the 404 there.
 */

const storefrontFrame = (page: import('@playwright/test').Page) =>
  Promise.all([
    expect(page.getByRole('banner')).toBeVisible(),
    expect(page.getByRole('contentinfo')).toBeVisible(),
  ]);

test('an address with a broken % escape gets a 400 inside the storefront frame', async ({
  page,
}) => {
  const response = await open(page, '/menu/%E0%A4%A');
  expect(response?.status()).toBe(400);
  expect(response?.headers()['cache-control']).toContain('no-store');
  expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("We couldn't read that address");
  await storefrontFrame(page);
  await expect(page.getByRole('link', { name: 'Back to the menu' })).toHaveAttribute(
    'href',
    '/menu',
  );
  await expectNoSidewaysScroll(page);
  await expectAccessible(page);
});

test('an address that does not exist gets the 404 with the page-eaten picture', async ({
  page,
}) => {
  const response = await open(page, '/no-such-page-here');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("We couldn't find that page");
  await storefrontFrame(page);
  await expectNoSidewaysScroll(page);
  await expectAccessible(page);
});

test('a page that fails while it renders gets the illustrated 500 with a way out', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.E2E_BASE_URL) && process.env.E2E_ERROR_ROUTE !== '1',
    'The server under test was started without E2E_ERROR_ROUTE=1.',
  );
  const response = await open(page, '/e2e-error');
  expect(response?.status()).toBe(500);
  const main = page.locator('main');
  await expect(main.getByRole('heading', { level: 1 })).toHaveText(
    'Something went wrong on our side',
  );
  await storefrontFrame(page);
  await expect(main.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Go home' })).toHaveAttribute('href', '/');
  // The reference matches the server's log line; the error's own words never reach the page.
  await expect(main.getByText(/^Reference\s+\S+$/)).toBeVisible();
  await expect(page.getByText('fails on purpose')).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await expectAccessible(page);

  // "Try again" asks the server again and lands on the same state, still usable.
  await main.getByRole('button', { name: 'Try again' }).click();
  await expect(main.getByRole('heading', { level: 1 })).toHaveText(
    'Something went wrong on our side',
  );
  await main.getByRole('link', { name: 'Go home' }).click();
  await expect(page).toHaveURL(/\/$/);
});
