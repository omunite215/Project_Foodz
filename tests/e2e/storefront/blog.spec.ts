import { expect, test } from '@playwright/test';
import { expectAccessible, expectNoSidewaysScroll, open } from './support';

/*
 * F13's public blog (S1–S3, S7): the list with its featured post, a tag's page, a post with its
 * cover, credit, body and BlogPosting data, and the not-found pages. Read-only against the seed:
 * "How we make our kimchi" (featured; Korean, Behind the kitchen) and the Thai curries guide.
 */

test.describe('The blog', () => {
  test('lists the posts, the featured one first, with the tags to browse', async ({ page }) => {
    await open(page, '/blog');
    await expect(page).toHaveTitle(/Blog/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    const main = page.locator('main');
    const kimchi = main.getByRole('link', { name: /How we make our kimchi/ }).first();
    await expect(kimchi).toBeVisible();
    await expect(main.getByRole('link', { name: /A short guide to Thai curries/ })).toBeVisible();
    await expect(main.getByRole('link', { name: 'Korean', exact: true }).first()).toBeVisible();
    await expectNoSidewaysScroll(page);
    await expectAccessible(page);
  });

  test("opens a tag's page with its posts", async ({ page }) => {
    await open(page, '/blog/tag/thai');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Thai');
    await expect(
      page.locator('main').getByRole('link', { name: /A short guide to Thai curries/ }),
    ).toBeVisible();
    await expect(
      page.locator('main').getByRole('link', { name: /How we make our kimchi/ }),
    ).toHaveCount(0);
    await expectAccessible(page);
  });

  test('reads a post: its title, date, cover, body and search data', async ({ page }) => {
    await open(page, '/blog/how-we-make-kimchi');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('How we make our kimchi');
    await expect(page.locator('main time').first()).toBeVisible();
    await expect(page.getByText(/min read/).first()).toBeVisible();
    await expect(page.locator('main article img').first()).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      /\/blog\/how-we-make-kimchi$/,
    );
    const data = await page.locator('script[type="application/ld+json"]').allTextContents();
    const posting = data.find((text) => text.includes('BlogPosting'));
    expect(posting).toBeDefined();
    expect(posting).not.toContain('<');
    expect(JSON.parse(posting ?? '{}')).toMatchObject({
      '@type': 'BlogPosting',
      headline: 'How we make our kimchi',
    });
    await expect(page.getByRole('link', { name: 'All posts' })).toBeVisible();
    await expectNoSidewaysScroll(page);
    await expectAccessible(page);
  });

  test('says an unknown post, tag or page is not found', async ({ page }) => {
    for (const path of ['/blog/no-such-post-here', '/blog/tag/no-such-tag', '/blog?page=99']) {
      // oxlint-disable-next-line no-await-in-loop
      const response = await page.goto(path);
      expect(response?.status()).toBe(404);
    }
  });
});
