import { expect, test } from '@playwright/test';
import { DISH_PHOTOS } from '../../../lib/dish-photos';
import { expectAccessible, expectNoSidewaysScroll, open } from './support';

const REFERRAL = 'utm_source=foodz&utm_medium=referral';

test.describe('Photo credits', () => {
  test('a dish page credits its Unsplash photographer under the photo', async ({ page }) => {
    await open(page, '/menu/bibimbap');
    const credit = page.locator('main').getByText('Photo by Nikolay Smeh on Unsplash');
    await expect(credit).toBeVisible();
    await expect(credit.getByRole('link', { name: 'Nikolay Smeh' })).toHaveAttribute(
      'href',
      `https://unsplash.com/@nikolay_smeh?${REFERRAL}`,
    );
    await expect(credit.getByRole('link', { name: 'Unsplash' })).toHaveAttribute(
      'href',
      `https://unsplash.com/?${REFERRAL}`,
    );
  });

  test('a Creative Commons photo names its title, author and licence, and says it was changed', async ({
    page,
  }) => {
    await open(page, '/menu/banh-khot');
    const credit = page
      .locator('main')
      .getByText('Photo: “Pho Lan” by kennejima on Flickr, CC BY 2.0, cut out from the original');
    await expect(credit).toBeVisible();
    await expect(credit.getByRole('link', { name: 'CC BY 2.0' })).toHaveAttribute(
      'href',
      'https://creativecommons.org/licenses/by/2.0/',
    );
    await expect(credit.getByRole('link', { name: '“Pho Lan”' })).toHaveAttribute(
      'href',
      'https://www.flickr.com/photos/17152247@N00/15346231724',
    );
  });

  test('the footer links to a page that credits every photo', async ({ page }) => {
    await open(page, '/');
    await page.getByRole('contentinfo').getByRole('link', { name: 'Photo credits' }).click();
    await expect(page).toHaveURL(/\/credits$/);
    await expect(page).toHaveTitle('Photo credits | Foodz');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Photo credits');

    const entries = page.locator('main li');
    await expect(entries).toHaveCount(DISH_PHOTOS.length);
    await expect(entries.filter({ hasText: 'Egg Stew' })).toContainText(
      'by Wutthichai Charoenburi on Flickr, CC BY 2.0, cut out from the original',
    );
    await expect(page.getByRole('link', { name: 'Original photo of Phở Bò' })).toHaveAttribute(
      'href',
      `https://unsplash.com/photos/LdMOXLJWfQ4?${REFERRAL}`,
    );
    await expectNoSidewaysScroll(page);
    await expectAccessible(page);
  });

  test('every dish photo is served as WebP', async ({ request }) => {
    for (const { src } of DISH_PHOTOS) {
      const response = await request.get(src);
      expect(response.status(), src).toBe(200);
      expect(response.headers()['content-type'], src).toBe('image/webp');
    }
  });
});
