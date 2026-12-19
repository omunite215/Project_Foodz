import { open } from '../account/support';
import { STAFF } from '../admin/support';
import {
  dishItem,
  expect,
  hydrated,
  signInAdmin,
  signInStaff,
  skipWithoutAdmin,
  test,
} from '../menu-admin/support';

/*
 * F12.5's flows that change dishes (A123, A132, A134, A137.3), at 1440 after the read-only specs:
 * a new dish saved as a draft, a dish hidden from its row and brought back with Undo, and an
 * admin marking a dish sold out and back on the menu from its page. Each puts back what it
 * changed; the new draft has its own name on every run.
 */

test.describe.configure({ mode: 'serial' });

test('Taylor saves a new dish as a draft', async ({ page }) => {
  const name = `Garlic Noodles ${Date.now() % 100_000}`;
  await signInStaff(page, STAFF.editor, '/admin/menu');
  await page.getByRole('link', { name: 'New dish' }).click();
  await expect(page).toHaveURL(/\/admin\/menu\/new$/);
  await hydrated(page);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await page
    .getByRole('textbox', { name: 'Description' })
    .fill('Wheat noodles tossed with garlic butter, spring onion and a little chili.');
  await page.getByRole('radio', { name: 'Thai' }).check({ force: true });
  await page.getByRole('textbox', { name: /^Price/ }).fill('12.5');
  await page.getByRole('textbox', { name: /^Price/ }).blur();
  await expect(page.getByRole('textbox', { name: /^Price/ })).toHaveValue('12.50');
  await page.getByRole('button', { name: 'Save draft' }).click();

  await expect(page).toHaveURL(/\/admin\/menu\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByText('Saved as a draft.').first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByText('No changes to save.')).toBeVisible();

  // It waits in Drafts.
  await open(page, '/admin/menu?tab=drafts');
  await hydrated(page);
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
});

test('Taylor hides a dish from its row and brings it back with Undo', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/menu');
  await open(page, '/admin/menu?q=simple+noodles');
  await hydrated(page);
  const row = dishItem(page, testInfo, 'Simple Noodles');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'More actions for Simple Noodles' }).click();
  await page.getByRole('menuitem', { name: 'Hide…' }).click();

  const dialog = page.getByRole('dialog', { name: 'Hide Simple Noodles?' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Reason (optional)').fill('Noodle delivery is late');
  const hide = dialog.getByRole('button', { name: 'Hide Simple Noodles' });
  await expect(hide).toBeEnabled({ timeout: 15_000 });
  await hide.click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });

  // Ten seconds to change her mind (A137.3).
  const undo = page.getByRole('button', { name: /^Undo/ }).first();
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(page.getByRole('button', { name: /^Undo/ })).toHaveCount(0, { timeout: 15_000 });

  await open(page, '/admin/menu?q=simple+noodles');
  await hydrated(page);
  await expect(dishItem(page, testInfo, 'Simple Noodles')).toBeVisible();
});

test('an admin marks a dish sold out and puts it back on the menu', async ({ page }) => {
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/menu');
  await open(page, '/admin/menu?q=simple+noodles');
  await hydrated(page);
  await page.getByRole('link', { name: 'Simple Noodles', exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Simple Noodles' })).toBeVisible();
  await hydrated(page);

  await page.getByRole('button', { name: 'Mark sold out…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark Simple Noodles sold out?' });
  await expect(dialog).toBeVisible();
  const mark = dialog.getByRole('button', { name: 'Mark sold out' });
  await expect(mark).toBeEnabled({ timeout: 15_000 });
  await mark.click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });

  const backOn = page.getByRole('button', { name: 'Back on the menu' });
  await expect(backOn).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Sold out since/).first()).toBeVisible();
  await backOn.click();
  await expect(page.getByRole('button', { name: 'Mark sold out…' })).toBeVisible({
    timeout: 15_000,
  });
});
