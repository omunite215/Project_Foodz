import { open } from '../account/support';
import { expectNoAxeViolations, STAFF } from '../admin/support';
import { expect, hydrated, signInStaff, test } from '../promotions/support';

/*
 * F13's flows that change posts and tags (project `blog-flows-1440`, after the read-only specs):
 * a draft written and saved as it's typed, deleted and restored; a seeded post unpublished and
 * published again, with the public page following; a tag added, renamed and deleted.
 */

const stamp = () => Date.now().toString(36).slice(-6);

test('an editor writes a draft that saves itself, then deletes and restores it', async ({
  page,
}) => {
  await signInStaff(page, STAFF.editor, '/admin/blog/new');
  await expect(page.getByRole('heading', { level: 1, name: 'New post' })).toBeVisible();
  const id = stamp();
  const title = `Dumplings ${id}`;
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  await expect(page.getByRole('textbox', { name: 'Address' })).toHaveValue(`dumplings-${id}`);
  await page
    .getByRole('textbox', { name: 'Excerpt' })
    .fill('Folded by hand each morning, steamed to order, and dipped in our own chilli oil.');
  const body = page.getByRole('textbox', { name: 'Body' });
  await body.click();
  await page.keyboard.type('Folded by hand every morning. ');
  await page.getByRole('button', { name: 'Bold' }).click();
  await page.keyboard.type('Steamed to order.');
  await page.getByRole('checkbox', { name: 'Korean' }).check();
  await expect(page.getByText(/^Saved /)).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/admin\/blog\/[0-9a-f-]{36}$/);
  const checks = page.getByRole('complementary', { name: 'Before publishing' });
  await expect(checks.getByText(/Not ready to publish/)).toBeVisible();
  await expectNoAxeViolations(page);

  await page.reload();
  await hydrated(page);
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title);
  await expect(page.getByRole('textbox', { name: 'Body' }).locator('strong')).toHaveText(
    'Steamed to order.',
  );
  await expect(page.getByRole('checkbox', { name: 'Korean' })).toBeChecked();

  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Delete ${title}?` });
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Recently deleted').first()).toBeVisible();
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).not.toHaveAttribute(
    'readonly',
    '',
  );
  await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();
});

test('a post comes off the blog and goes back, and readers follow', async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/blog');
  await page
    .getByRole('link', { name: 'Bánh khọt at home', exact: true })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bánh khọt at home' })).toBeVisible({
    timeout: 20_000,
  });
  await hydrated(page);
  await page.getByRole('button', { name: 'Unpublish' }).click();
  const off = page.getByRole('dialog', { name: 'Unpublish Bánh khọt at home?' });
  await off.getByRole('textbox', { name: /Reason/ }).fill('Checking the recipe with the chef');
  await off.getByRole('button', { name: 'Unpublish', exact: true }).click();
  await expect(off).toBeHidden();
  await expect(page.getByText('Unpublished: Checking the recipe with the chef')).toBeVisible();
  expect((await page.request.get('/blog/banh-khot-at-home')).status()).toBe(404);

  await page.getByRole('button', { name: 'Publish again' }).click();
  const back = page.getByRole('dialog', { name: 'Publish Bánh khọt at home again?' });
  await back.getByRole('button', { name: 'Publish again' }).click();
  await expect(back).toBeHidden();
  await expect(page.getByRole('button', { name: 'Unpublish' })).toBeVisible();
  expect((await page.request.get('/blog/banh-khot-at-home')).status()).toBe(200);
});

test('a tag is added, renamed after a question, and deleted', async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/blog/tags');
  const name = `Grill ${stamp()}`;
  await page.getByRole('textbox', { name: 'Name' }).fill(name);
  await page.getByRole('button', { name: 'Add tag' }).click();
  await expect(page.locator('#main').getByText(`${name} is a tag now.`)).toBeVisible();
  await page.getByRole('button', { name: `Edit ${name}` }).click();
  const renamed = `${name} BBQ`.slice(0, 24);
  await page.getByRole('textbox', { name: 'Name' }).last().fill(renamed);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const ask = page.getByRole('dialog', { name: 'Rename the tag?' });
  await expect(ask).toContainText(`Rename ${name} to ${renamed}?`);
  await ask.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(page.locator('#main').getByText(`${renamed} is saved.`)).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: `Delete ${renamed}` }).click();
  const gone = page.getByRole('dialog', { name: `Delete ${renamed}?` });
  await gone.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('#main').getByText(`${renamed} is deleted.`)).toBeVisible();
  await open(page, '/admin/blog/tags');
  await expect(page.getByRole('button', { name: `Edit ${renamed}` })).toHaveCount(0);
});
