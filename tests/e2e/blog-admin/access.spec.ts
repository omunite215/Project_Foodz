import type { Page } from '@playwright/test';
import { open } from '../account/support';
import { expectNoAxeViolations, signInDemoAdmin, STAFF } from '../admin/support';
import { expect, hydrated, signInStaff, test } from '../promotions/support';

/*
 * F13's staff screens, read-only (projects `blog-375` and `blog-1440`): the kitchen's gate, the
 * posts list, a post's editor and preview, the tags, the demo admin's read-only view and an
 * unknown post. With axe at both widths.
 */

const KIMCHI = 'How we make our kimchi';

const postLink = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true }).filter({ visible: true }).first();

async function openKimchi(page: Page) {
  await postLink(page, KIMCHI).click();
  await expect(page).toHaveURL(/\/admin\/blog\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: KIMCHI })).toBeVisible({
    timeout: 20_000,
  });
  await hydrated(page);
}

test('the kitchen gets the gate and no post', async ({ page }) => {
  await signInStaff(page, STAFF.kitchen, '/admin/blog');
  await expect(
    page.getByRole('heading', { name: "You don't have access to this page" }),
  ).toBeVisible();
  await expect(page.getByText(KIMCHI)).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('an editor sees the posts with their states, tags and tabs', async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/blog');
  await expect(postLink(page, KIMCHI)).toBeVisible();
  await expect(page.getByText('Featured').filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'New post' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tags', exact: true })).toBeVisible();
  await expectNoAxeViolations(page);
});

test("an editor opens a post's editor and its preview", async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/blog');
  await openKimchi(page);
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(KIMCHI);
  await expect(page.getByRole('textbox', { name: 'Address' })).toHaveAttribute('readonly', '');
  await expect(page.getByRole('textbox', { name: 'Body' })).toContainText('kimchi');
  await expect(page.getByRole('heading', { name: 'Before publishing' })).toBeVisible();
  await expectNoAxeViolations(page);
  await open(page, `${new URL(page.url()).pathname}/preview`);
  await expect(page.getByRole('heading', { level: 1, name: KIMCHI })).toBeVisible();
  await expect(page.getByText('Preview of the saved post.')).toBeVisible();
  await expectNoAxeViolations(page);
});

test('the demo admin reads the blog with every change shut', async ({ page }) => {
  await signInDemoAdmin(page, '/admin/blog');
  await hydrated(page);
  await expect(page.getByRole('link', { name: 'New post' })).toHaveCount(0);
  await openKimchi(page);
  await expect(page.getByText('Read-only in the demo').first()).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveAttribute(
    'readonly',
    '',
  );
  await expect(page.getByRole('button', { name: 'Unpublish' })).toHaveCount(0);
  await expect(page.getByRole('toolbar', { name: 'Formatting' })).toHaveCount(0);
  await expectNoAxeViolations(page);
  await open(page, '/admin/blog/tags');
  await expect(page.getByRole('heading', { level: 1, name: 'Tags' })).toBeVisible();
  await expect(page.getByText('Read-only in the demo').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add tag' })).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('an unknown post is not found', async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/blog');
  await open(page, '/admin/blog/00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('heading', { name: 'Post not found' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to the blog' })).toBeVisible();
  await expectNoAxeViolations(page);
});
