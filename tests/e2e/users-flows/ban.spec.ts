import { createOTP } from '@better-auth/utils/otp';
import type { Browser, Page } from '@playwright/test';
import { asOwnNetwork, open, SAMPLE_PASSWORD } from '../account/support';
import { codeFor, expect, signInStaff, STAFF, test } from '../admin/support';
import { expectAccessibleBothThemes } from '../support/support';

/*
 * F11's main flows, at 1440 after the read-only projects (they change Priya's account and put it
 * back): Morgan bans Priya from her account page with "What will happen" and the code step, the
 * ban panel shows, Priya reads the ban screen, Morgan undoes it within the 10 minutes; then Priya
 * turns two-factor sign-in on from Security, saves her codes, and turns it off again.
 */

const PRIYA = 'second.customer@foodz.example';

// One after another: each test changes Priya's account, and a ban signs her out everywhere.
test.describe.configure({ mode: 'serial' });

async function signInCustomer(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
): Promise<Page> {
  const context = await browser.newContext();
  await asOwnNetwork(context, baseURL);
  const page = await context.newPage();
  await open(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  return page;
}

/** The key the setup shows ("JBSW Y3DP …") back to the raw secret the app derives codes from. */
function rawSecret(keyWords: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = keyWords.replaceAll(/\s+/g, '').toUpperCase();
  let bits = '';
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value >= 0) bits += value.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

test('a run stopped half way is put back first (Morgan undoes her own ban within 10 minutes)', async ({
  page,
}) => {
  await signInStaff(page, STAFF.support, '/admin/users?q=second.customer');
  await page.getByRole('link', { name: 'Priya Shah' }).filter({ visible: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Priya Shah' })).toBeVisible();
  const leftover = page.getByRole('button', { name: /^Undo ban[ ,·]/ });
  if (!(await leftover.isVisible())) return;
  await leftover.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Undo ban', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ban', exact: true })).toBeVisible({
    timeout: 20_000,
  });
});

test('Morgan bans Priya with the preview and the code, Priya reads the ban screen, Morgan undoes it', async ({
  page,
  browser,
  baseURL,
}) => {
  await signInStaff(page, STAFF.support, '/admin/users?q=second.customer');
  await page.getByRole('link', { name: 'Priya Shah' }).filter({ visible: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Priya Shah' })).toBeVisible();
  // The ban dialog: what will happen, from the server, before anything happens (A88.2).
  await page.getByRole('button', { name: 'Ban', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Ban Priya Shah?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'What will happen' })).toBeVisible();
  await expect(dialog.getByText("We'll email Priya.")).toBeVisible();
  await dialog.getByLabel('Start with').selectOption({ label: 'Breaking our Terms' });
  await expect(dialog.getByLabel('Reason Priya sees (optional)')).toHaveValue('Breaking our Terms');
  // Any order Priya has open is let finish, so the test never cancels one (A90.1).
  const finishes = dialog.getByText('Let it finish', { exact: true });
  for (let index = 0; index < (await finishes.count()); index += 1) {
    await finishes.nth(index).click();
  }
  const notes = dialog.getByLabel('Why it can finish');
  for (let index = 0; index < (await notes.count()); index += 1) {
    await notes.nth(index).fill('A test hand-over; the ban is undone at once.');
  }
  await dialog.getByText('7 days', { exact: true }).click();
  await expect(dialog.getByText(/^Until .* \(Boston time\)$/)).toBeVisible();
  await expectAccessibleBothThemes(page);

  // The code step (A99.1): asked at most every 10 minutes, so a fresh session may not need it.
  const code = dialog.getByLabel('6-digit code from your authenticator app');
  if (await code.isVisible()) await code.fill(await codeFor(STAFF.support));
  await dialog.getByRole('button', { name: 'Ban Priya' }).click();
  // Either it went through, or the server asked for the code (STEP_UP_REQUIRED).
  await Promise.race([
    dialog.waitFor({ state: 'hidden', timeout: 20_000 }),
    code.waitFor({ state: 'visible', timeout: 20_000 }),
  ]);
  if (await code.isVisible()) {
    await code.fill(await codeFor(STAFF.support));
    await dialog.getByRole('button', { name: 'Ban Priya' }).click();
  }
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByText('Priya Shah is banned.').first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Banned' })).toBeFocused();
  await expect(page.getByText('Breaking our Terms').first()).toBeVisible();
  const undo = page.getByRole('button', { name: /^Undo ban · / });
  await expect(undo).toBeVisible();
  await expectAccessibleBothThemes(page);

  // Priya: the right password shows the ban screen with the reason, never a staff name.
  const priya = await signInCustomer(browser, baseURL, PRIYA);
  await expect(
    priya.getByRole('heading', { level: 1, name: 'Your Foodz account is suspended' }),
  ).toBeVisible();
  await expect(priya.getByText('Breaking our Terms')).toBeVisible();
  await expect(priya.getByText(/Morgan|Diaz/)).toHaveCount(0);
  await priya.context().close();

  // Undo within the 10 minutes, no code (A93.1).
  await undo.click();
  const undoDialog = page.getByRole('dialog', { name: "Undo Priya Shah's ban?" });
  await expect(undoDialog).toBeVisible();
  await undoDialog.getByRole('button', { name: 'Undo ban' }).click();
  await expect(undoDialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByText("Priya Shah's ban is undone.").first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Banned' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Priya Shah' })).toBeFocused();
});

test('Priya turns two-factor sign-in on, saves her codes, and turns it off', async ({
  browser,
  baseURL,
}) => {
  const page = await signInCustomer(browser, baseURL, PRIYA);
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  await open(page, '/account/security');
  const card = page.getByRole('region', { name: 'Two-factor sign-in' });
  await card.getByRole('button', { name: 'Turn on' }).click();

  await expect(card.getByRole('heading', { name: /Confirm your password/ })).toBeFocused();
  await card.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
  await card.getByRole('button', { name: 'Continue' }).click();

  await expect(card.getByRole('heading', { name: /Scan this code/ })).toBeFocused();
  await expect(card.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
  const key =
    (await card.locator('p.font-mono').filter({ visible: true }).first().textContent()) ?? '';
  expect(key).toMatch(/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/);
  await expectAccessibleBothThemes(page);
  await card
    .getByLabel('6-digit code from the app')
    .fill(await createOTP(rawSecret(key), { digits: 6 }).totp());
  await card.getByRole('button', { name: 'Turn on' }).click();

  await expect(card.getByRole('heading', { name: /Save your backup codes/ })).toBeFocused();
  await expect(card.getByRole('list', { name: 'Backup codes' }).getByRole('listitem')).toHaveCount(
    10,
  );
  // Blocked until ticked: it stays focusable and says why when pressed (aria-disabled).
  await card.getByRole('button', { name: 'Done' }).click({ force: true });
  await expect(card.getByText("Tick the box once you've saved your codes.")).toBeVisible();
  await card.getByLabel("I've saved my backup codes").check();
  await card.getByRole('button', { name: 'Done' }).click();
  await expect(
    card.getByText("Two-factor sign-in is on. We'll ask for a code when you sign in."),
  ).toBeVisible();
  await expect(card.getByText('On', { exact: true })).toBeVisible();

  // Turn it off again (customers may).
  await card.getByRole('button', { name: 'Turn off' }).click();
  await card.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
  await card.getByRole('button', { name: 'Turn off' }).click();
  await expect(card.getByRole('button', { name: 'Turn on' })).toBeVisible({ timeout: 20_000 });
  await page.context().close();
});
