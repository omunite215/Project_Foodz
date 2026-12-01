import type { Page, TestInfo } from '@playwright/test';
import {
  ACCOUNTS,
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  adminTotpSecret,
  expectNoSidewaysScroll,
  open,
  SAMPLE_PASSWORD,
  totp,
} from '../account/support';
import { expect, signInDemoAdmin, signInStaff, STAFF, test } from '../admin/support';
import { expectAccessibleBothThemes } from '../support/support';

/*
 * F11's staff and customer screens, read-only (design 1, 2, 4.4, 4.5, 6.2): the user list with
 * its tabs, search and filters in the address; Ezra's account page with the flags as sentences;
 * the kitchen's gate; the demo admin's masked rows; and Sam's ban screen after the right
 * password. At 375, 1024 and 1440, with axe in both colour schemes.
 */

const phone = (testInfo: TestInfo) => testInfo.project.name === 'users-375';

/** Review S1: role and status chips stay inside their cells (a long status wraps). */
async function expectChipsInCells(page: Page) {
  const spilled = await page
    .locator('table')
    .first()
    .evaluate((table) => {
      const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent?.trim());
      const bad: string[] = [];
      for (const column of ['Role', 'Status'].map((name) => heads.indexOf(name))) {
        for (const row of table.querySelectorAll('tbody tr')) {
          const cell = row.children[column];
          const chip = cell?.querySelector('span');
          if (!cell || !chip) continue;
          const box = chip.getBoundingClientRect();
          const room = cell.getBoundingClientRect();
          if (box.right > room.right + 0.5 || chip.scrollWidth > chip.clientWidth + 1) {
            bad.push(chip.textContent ?? '');
          }
        }
      }
      return bad;
    });
  expect(spilled).toEqual([]);
}

test('Morgan finds an account by phone, reads the flags and the tabs, all in the address', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.support, '/admin/users');
  await expect(page).toHaveTitle('Users | Foodz Admin');
  if (!phone(testInfo)) {
    await expect(page.getByRole('link', { name: 'Users', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // SUPPORT never has the Staff tab (U16).
    await expect(page.getByRole('navigation', { name: 'Accounts' })).toBeVisible();
    await expect(page.getByRole('link', { name: /^Staff, / })).toHaveCount(0);
  }
  await expectNoSidewaysScroll(page);
  if (!phone(testInfo)) await expectChipsInCells(page);
  await expectAccessibleBothThemes(page);

  // A86.4: a phone number finds Ezra, and the row says what matched.
  await page.getByLabel('Search name, email, phone or order').fill('617 555 0188');
  await expect(page).toHaveURL(/q=617/);
  const ezra = page
    .getByRole(phone(testInfo) ? 'listitem' : 'row')
    .filter({ hasText: 'Ezra Cole' });
  await expect(ezra.first()).toBeVisible();
  await expect(ezra.first().getByText('(617) 555-0188')).toBeVisible();
  await expect(
    ezra
      .first()
      .getByText(/Same phone as a banned account|2 flags/)
      .filter({ visible: true })
      .first(),
  ).toBeVisible();

  // Filters live in the address; a chip removes one.
  await page.getByRole('button', { name: /^Filters/ }).click();
  await expect(page.getByRole('heading', { name: 'Filters' })).toBeFocused();
  await page.getByLabel('Card also used by a banned account').check();
  await page.getByRole('button', { name: 'Show accounts' }).click();
  await expect(page).toHaveURL(/flag=shared-card/);
  await expect(
    page.getByRole('button', { name: 'Remove filter: Card also used by a banned account' }),
  ).toBeVisible();
  await expectAccessibleBothThemes(page);

  // Ezra's account: the flags as sentences, Sam's name a link (design 2.8).
  await ezra.first().getByRole('link', { name: 'Ezra Cole' }).click();
  await expect(page).toHaveURL(/\/admin\/users\/[0-9a-f-]{36}$/);
  await expect(page).toHaveTitle('Customer account | Foodz Admin');
  await expect(page.getByRole('heading', { level: 1, name: 'Ezra Cole' })).toBeVisible();
  const flags = page.getByRole('region', { name: 'Flags' }).filter({ visible: true });
  await expect(flags.getByText(/Same phone as a banned account: /)).toBeVisible();
  await expect(flags.getByText(/Only the card's fingerprint is compared\./)).toBeVisible();
  await expect(flags.getByRole('link').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ban', exact: true })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);

  // History is its own link tab; the title says so without a name.
  await page
    .getByRole('navigation', { name: 'Account sections' })
    .getByRole('link', { name: 'History' })
    .click();
  await expect(page).toHaveURL(/view=history/);
  await expect(page.getByRole('heading', { name: 'Account history' })).toBeVisible();
});

test('the banned tab, a backfilled ban and the ban panel', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.support, '/admin/users?tab=banned');
  await expect(page.getByText('Sam Rivera').filter({ visible: true }).first()).toBeVisible();
  if (!phone(testInfo)) await expectChipsInCells(page);
  await page.getByRole('link', { name: 'Sam Rivera' }).filter({ visible: true }).first().click();
  await expect(page).toHaveTitle('Customer account | Foodz Admin');
  await expect(page.getByRole('heading', { level: 2, name: 'Banned' })).toBeVisible();
  await expect(page.getByText('Reason Sam sees')).toBeVisible();
  // SUPPORT can't lift (A93.3); the panel says so.
  await expect(page.getByRole('button', { name: 'Lift ban' })).toHaveCount(0);
  await expect(page.getByText('Only an admin can lift a ban.')).toBeVisible();
  await expectAccessibleBothThemes(page);
  if (testInfo.project.name !== 'users-1440') return;

  // Review S8: a partner's overview has the Rating tile and the reports about and from him.
  await open(page, '/admin/users?q=approved.partner');
  await page.getByRole('link', { name: 'Diego Alvarez' }).filter({ visible: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Diego Alvarez' })).toBeVisible();
  const shown = (text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();
  await expect(shown(/^Rating$/)).toBeVisible();
  await expect(shown(/^About Diego: \d+ upheld reports? in 30 days$/)).toBeVisible();
  await expect(shown(/^From Diego: \d+$/)).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'See all reports' }).filter({ visible: true }).first(),
  ).toHaveAttribute('href', /^\/admin\/partners\/[0-9a-f-]{36}\?view=reports$/);
  await expectAccessibleBothThemes(page);
});

test('an admin sees the Staff tab and staff accounts', async ({ page }, testInfo) => {
  test.skip(phone(testInfo), 'The tab menu is covered at 375 by the list test.');
  const secret = adminTotpSecret();
  test.skip(
    !secret || !ADMIN_PASSWORD,
    'Needs the seeded admin (SEED_ADMIN_PASSWORD, E2E_SEED_OUTPUT).',
  );
  await open(page, `/sign-in?callbackUrl=${encodeURIComponent('/admin/users?tab=staff')}`);
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('6-digit code').fill(totp(secret ?? ''));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/admin\/users/, { timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('link', { name: /^Staff, / })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('columnheader', { name: /Cases held/ })).toBeVisible();
  await expectAccessibleBothThemes(page);
});

test('the kitchen gets the no-access page with no account data', async ({ page }) => {
  await signInStaff(page, STAFF.kitchen, '/admin/users');
  await expect(
    page.getByRole('heading', { level: 1, name: "You don't have access to this page" }),
  ).toBeVisible();
  await expect(
    page.getByText("You don't have access to users. Ask an admin if you need it."),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to the board' })).toBeVisible();
  await expect(page.getByText('mila.customer@foodz.example')).toHaveCount(0);
});

test('the demo admin reads real people masked', async ({ page }) => {
  await signInDemoAdmin(page, '/admin/users');
  await expect(
    page.getByText('Hidden for demo staff').filter({ visible: true }).first(),
  ).toBeVisible();
  // Sample and demo accounts show in full; real people are masked (A100.1).
  await expect(page.getByText(/^[A-Z]•••$/).first()).toBeAttached();
});

// Sign-in attempts per email are limited (F2), so the ban screen is read at the customer
// widths (375 and 1440) and the attempts that follow it at 1440 only.
const wide = (testInfo: TestInfo) => testInfo.project.name === 'users-1440';

test('Sam signs in and reads the ban screen, never the word "ban"', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'users-1024', 'Customer screens: 375 and 1440.');
  await open(page, '/sign-in');
  await page.getByLabel('Email').fill(ACCOUNTS.suspended);
  await page.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const heading = page.getByRole('heading', { level: 1, name: 'Your Foodz account is suspended' });
  await expect(heading).toBeFocused();
  await expect(page).toHaveTitle('Your account is suspended | Foodz');
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText('Since')).toBeVisible();
  await expect(page.getByRole('link', { name: /Call Foodz Kitchen/ })).toHaveAttribute(
    'href',
    /^tel:/,
  );
  await expect(page.getByText(/\bban(ned)?\b/i)).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);

  // S1.4: a reload shows the ordinary form; nothing about the ban is kept.
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached', timeout: 20_000 });
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page).toHaveTitle('Sign in | Foodz');
  await expect(page.getByLabel('Email')).toHaveValue('');
  if (!wide(testInfo)) return;

  // D15: "Sign in with another account" brings back an empty form.
  await page.getByLabel('Email').fill(ACCOUNTS.suspended);
  await page.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Sign in with another account' }).click();
  await expect(page.getByLabel('Email')).toHaveValue('');
  await expect(page.getByLabel('Email')).toBeFocused();
});

test("Nora's partner ban screen keeps Tab inside it, never on the page behind", async ({
  page,
}, testInfo) => {
  // Review S5: one sign-in, on the phone the partner app is built for.
  test.skip(!phone(testInfo), 'The partner app: 375.');
  await open(page, `/sign-in?callbackUrl=${encodeURIComponent('/partner')}`);
  await page.getByLabel('Email').fill('banned.partner@foodz.example');
  await page.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('[data-partner-ban-screen]')).toBeVisible();
  await expect(page).toHaveTitle('Your account is suspended | Foodz Partner');
  for (let press = 0; press < 10; press += 1) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => {
      const active = document.activeElement;
      return (
        !active || active === document.body || Boolean(active.closest('[data-partner-ban-screen]'))
      );
    });
    expect(inside, `Tab ${press + 1} stays on the ban screen`).toBe(true);
  }
  await expectAccessibleBothThemes(page);
});

test('a wrong password on a suspended account reads like any wrong password', async ({
  page,
}, testInfo) => {
  test.skip(!wide(testInfo), 'One attempt is enough; attempts per email are limited.');
  await open(page, '/sign-in');
  await page.getByLabel('Email').fill(ACCOUNTS.suspended);
  await page.getByLabel('Password', { exact: true }).fill('not-the-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/That email and password don't match/).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your Foodz account is suspended' })).toHaveCount(
    0,
  );
});
