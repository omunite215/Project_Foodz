import type { Page } from '@playwright/test';
import { open } from '../account/support';
import { expectNoAxeViolations, signInDemoAdmin, STAFF } from '../admin/support';
import {
  expect,
  hydrated,
  isWide,
  signInAdmin,
  signInStaff,
  skipWithoutAdmin,
  test,
} from '../promotions/support';

/*
 * F15 (projects `content-375` and `content-1440`): the five site pages as a guest, with their
 * version lines, "On this page", the FAQ's questions and the old addresses; the staff list, an
 * editor publishing About and restoring it, the Terms kept for an admin and published with a
 * code; the kitchen's gate and the demo admin's read-only screens. Axe on every screen. Flows
 * that publish run at 1440 only, so the two projects never race on the same page.
 */

async function title(page: Page, name: string | RegExp) {
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible({ timeout: 20_000 });
}

test('a guest reads the Terms, the FAQ, the Refund Policy and About', async ({ page }) => {
  await open(page, '/terms');
  await title(page, 'Terms and Conditions');
  await expect(page.getByText(/^Version \d+/)).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'On this page' })).toBeVisible();
  await expectNoAxeViolations(page);

  await open(page, '/faq');
  const questions = page.getByRole('navigation', { name: 'Questions' });
  await expect(questions).toBeVisible();
  const first = questions.getByRole('link').first();
  const target = (await first.getAttribute('href')) ?? '';
  expect(target).toMatch(/^#[a-z0-9-]+$/);
  await first.click();
  await expect(page.locator(target)).toBeFocused();
  await expect(page.getByRole('heading', { name: "Didn't find your answer?" })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Contact us' }).last()).toHaveAttribute(
    'href',
    '/contact',
  );
  await expectNoAxeViolations(page);

  await open(page, '/refund-policy');
  await expect(page.getByText(/^Last updated /)).toBeVisible();
  await expectNoAxeViolations(page);

  await open(page, '/about');
  await expect(page.getByText(/Last updated/)).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('old addresses and capitals land on the pages in one hop', async ({ page }) => {
  for (const [from, to] of [
    ['/TOS', '/terms'],
    ['/refunds', '/refund-policy'],
    ['/privacy-policy', '/privacy'],
    ['/Terms', '/terms'],
  ] as const) {
    const response = await page.request.get(from, { maxRedirects: 0 });
    expect(response.status(), from).toBe(308);
    expect(new URL(response.headers().location ?? '', 'http://x').pathname, from).toBe(to);
  }
});

test('the kitchen gets the gate; the demo admin reads, read-only', async ({ page }) => {
  await signInStaff(page, STAFF.kitchen, '/admin/content');
  await expect(
    page.getByRole('heading', { name: "You don't have access to this page" }),
  ).toBeVisible();
  await expectNoAxeViolations(page);
});

test('the demo admin sees the items and an editor with every change shut', async ({ page }) => {
  await signInDemoAdmin(page, '/admin/content');
  await hydrated(page);
  await title(page, 'Site content');
  await expect(page.getByText(/Changes waiting to be published stay hidden/)).toBeVisible();
  await expectNoAxeViolations(page);
  await open(page, '/admin/content/pages/about');
  await expect(page.getByText(/Read-only in the demo/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('an editor edits About, publishes it, and puts the old words back', async ({
  page,
}, testInfo) => {
  test.skip(!isWide(testInfo), 'Publishing runs at 1440 only.');
  await signInStaff(page, STAFF.editor, '/admin/content');
  await title(page, 'Site content');
  await expectNoAxeViolations(page);
  await page
    .getByRole('link', { name: 'About Foodz', exact: true })
    .filter({ visible: true })
    .click();
  await title(page, 'About Foodz');
  await hydrated(page);
  const field = page.getByRole('textbox', { name: 'Title', exact: true });
  const before = await field.inputValue();
  const changed = `About our Boston kitchen ${Date.now() % 10_000}`;
  await field.fill(changed);
  await expect(page.getByRole('main').getByText(/^Saved /)).toBeVisible({ timeout: 20_000 });
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('main').getByText(/^Published version \d+/)).toBeVisible({
    timeout: 20_000,
  });

  await open(page, '/about');
  await title(page, changed);

  // History: the version before goes back into the editor, then live again.
  await open(page, '/admin/content/pages/about');
  const restore = page.getByRole('button', { name: /^Restore version \d+$/ }).first();
  await restore.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('main').getByText(/is back in the editor/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(field).toHaveValue(before);
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('main').getByText(/^Published version \d+/)).toBeVisible({
    timeout: 20_000,
  });
  await open(page, '/about');
  await title(page, before);
});

test('an editor may change the Terms but only an admin publishes them, with a code', async ({
  page: editor,
  browser,
}, testInfo) => {
  test.skip(!isWide(testInfo), 'Publishing runs at 1440 only.');
  await signInStaff(editor, STAFF.editor, '/admin/content/pages/terms');
  await title(editor, 'Terms and Conditions');
  await expect(editor.getByText('Only an admin publishes this page.')).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Publish' })).toHaveCount(0);

  const secret = skipWithoutAdmin();
  // The admin signs in on a browser of their own, so the editor's session stays out of it.
  const adminBrowser = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: editor.viewportSize(),
  });
  const page = await adminBrowser.newPage();
  await open(page, '/terms');
  const line = (await page.getByText(/^Version \d+/).textContent()) ?? '';
  const live = Number(/Version (\d+)/.exec(line)?.[1] ?? 0);
  await signInAdmin(page, secret, '/admin/content/pages/terms');
  const field = page.getByRole('textbox', { name: 'Title', exact: true });
  const current = await field.inputValue();
  await field.fill(current.endsWith('.') ? current.slice(0, -1) : `${current}.`);
  await expect(page.getByRole('main').getByText(/^Saved /)).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Publish' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('6-digit code from your authenticator app')).toBeVisible();
  await expectNoAxeViolations(page);
  await dialog.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('main').getByText(/^Published version \d+/)).toBeVisible({
    timeout: 20_000,
  });
  await open(page, '/terms');
  await expect(page.getByText(new RegExp(`^Version ${live + 1}`))).toBeVisible();
  await adminBrowser.close();
});
