import type { Browser, Page } from '@playwright/test';
import { ACCOUNTS, asOwnNetwork, DEMO_PASSWORD, expect, signIn, test } from '../account/support';
import { signInDemoAdmin } from '../admin/support';
import { PARTNERS, signInTo } from '../partner/support';

/*
 * F19 2.3 (F17 gap): each inbox works before any script runs. A streamed loading state needs a
 * script to swap the list in, so without scripts the page showed only a skeleton; the inboxes
 * now arrive whole. Signed in with scripts, then the same cookies in a browser without them.
 */

async function withoutScripts(browser: Browser, signedIn: Page, baseURL: string | undefined) {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    storageState: await signedIn.context().storageState(),
  });
  await asOwnNetwork(context, baseURL);
  return context.newPage();
}

async function expectWholeInbox(page: Page, path: string) {
  const response = await page.goto(path);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  // The list (by day) or its empty state, never the loading state.
  await expect(
    page.locator('main section[aria-labelledby^="day-"]').or(page.getByText(/^No /)).first(),
  ).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
}

test.describe('inboxes without scripts', () => {
  test.skip(!DEMO_PASSWORD, 'DEMO_PASSWORD is not set (the demo accounts sign in with it).');

  test("the customer's inbox", async ({ page, browser, baseURL }) => {
    await signIn(page, ACCOUNTS.demo, DEMO_PASSWORD);
    const bare = await withoutScripts(browser, page, baseURL);
    await expectWholeInbox(bare, '/account/notifications');
    await bare.context().close();
  });

  test("the courier's inbox", async ({ page, browser, baseURL }) => {
    await signInTo(page, PARTNERS.riley);
    const bare = await withoutScripts(browser, page, baseURL);
    await expectWholeInbox(bare, '/partner/notifications');
    await bare.context().close();
  });

  test('the staff inbox', async ({ page, browser, baseURL }) => {
    await signInDemoAdmin(page, '/admin/notifications');
    const bare = await withoutScripts(browser, page, baseURL);
    await expectWholeInbox(bare, '/admin/notifications');
    await bare.context().close();
  });
});
