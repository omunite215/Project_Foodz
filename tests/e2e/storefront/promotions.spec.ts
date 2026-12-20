import { expect, test } from '@playwright/test';
import { expectAccessible, expectNoSidewaysScroll, isPhone, open } from './support';

/*
 * F12's storefront changes (design 8.1, 8.2, 8.4, 8.5), whatever campaigns the database runs: the
 * bar's code never splits and a closed bar stays closed for the visit, Home's "Order now" names
 * its offer, and an offer that reaches its known end ends in place, on the page already open.
 * At 375 and 1440.
 */

const DAY = 86_400_000;

test('the bar keeps its code whole and stays closed across pages (U16, S1.4)', async ({
  page,
}, testInfo) => {
  await open(page, '/');
  const bar = page.getByRole('region', { name: 'Announcement' });
  test.skip((await bar.count()) === 0, 'No campaign is in the bar.');
  await expect(bar).toBeVisible();
  // Nothing is clamped; the code is one unbroken piece on its line.
  const line = bar.locator('p').first();
  expect(await line.evaluate((element) => getComputedStyle(element).webkitLineClamp)).toMatch(
    /none|^$/,
  );
  const pieces = await bar.evaluate((element) =>
    [...element.querySelectorAll('span')]
      .filter(
        (span) => span.offsetParent !== null && getComputedStyle(span).whiteSpace === 'nowrap',
      )
      .map((span) => span.getClientRects().length),
  );
  for (const rects of pieces) expect(rects).toBe(1);
  if (isPhone(testInfo)) await expectNoSidewaysScroll(page);
  await expectAccessible(page);

  // The bar closed here is the one that must stay away: when the promotions suites reseed their
  // fixtures meanwhile, another campaign can rightly take the bar.
  const words = (await bar.locator('[data-bar-line]').textContent()) ?? '';
  expect(words).not.toBe('');
  const closed = page.getByRole('region', { name: 'Announcement' }).filter({ hasText: words });
  await bar.getByRole('button', { name: 'Close announcement' }).click();
  await expect(bar).toHaveCount(0);
  const cookie = (await page.context().cookies()).find((item) => item.name === 'foodz_bar');
  expect(decodeURIComponent(cookie?.value ?? '')).toMatch(/^[0-9a-f-]{36}(,[0-9a-f-]{36})*$/);
  await page.reload();
  await expect(closed).toHaveCount(0);
  await open(page, '/menu');
  await expect(closed).toHaveCount(0);
});

test("Home's offer names itself in its button and ends in place at its end (S4.5, U14)", async ({
  page,
}) => {
  await page.clock.install({ time: new Date() });
  await open(page, '/');
  const offers = page
    .locator('section')
    .filter({ has: page.getByRole('button', { name: 'Copy code' }) });
  test.skip((await offers.count()) === 0, 'No Home campaign with a code is running.');
  // Found by its title: "Copy code" goes at the end, so it can't name the banner then.
  const title = (await offers.first().getByRole('heading').first().textContent()) ?? '';
  const banner = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) })
    .last();
  const order = banner.getByRole('link', { name: /^Order now, / }).first();
  if (await order.count()) {
    await expect(order).toBeVisible();
    // Side by side from 375; two rows only at 320 (design 8.2).
    const copy = banner.getByRole('button', { name: 'Copy code' }).first();
    const [a, b] = [await order.boundingBox(), await copy.boundingBox()];
    if (a && b) expect(Math.abs(a.y - b.y)).toBeLessThan(2);
  }
  await expect(banner.getByText(/^Ends in /).first()).toBeVisible();

  // Past every running offer's end: each ends where it stands, without a reload.
  await page.clock.fastForward(400 * DAY);
  await expect(banner.getByText('Offer ended').first()).toBeVisible();
  await expect(banner.getByText(/ended .+, so it can't be used any more\.$/).first()).toBeVisible();
  await expect(banner.getByRole('button', { name: 'Copy code' })).toHaveCount(0);
  // The food can still be ordered at its normal price.
  if (await order.count()) await expect(order).toBeVisible();
  await expectAccessible(page);
});
