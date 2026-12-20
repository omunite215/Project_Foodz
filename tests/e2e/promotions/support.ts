import type { Page, TestInfo } from '@playwright/test';
import { ADMIN_EMAIL, ADMIN_PASSWORD, adminTotpSecret, freshTotp, open } from '../account/support';
import { expect, signInStaff as signInSample, test } from '../admin/support';

export { expect, test };

/** The promotions projects: `promotions-375`, `promotions-1024`, `promotions-1440`. */
export const isPhone = (testInfo: TestInfo) => testInfo.project.name.endsWith('-375');
export const isWide = (testInfo: TestInfo) => testInfo.project.name.endsWith('-1440');

/** The page has hydrated: its scripts answer clicks (set by the root providers). */
export const hydrated = (page: Page) =>
  page.locator('html[data-hydrated]').waitFor({ state: 'attached', timeout: 20_000 });

/** A sample staff member signed in, on `path`, with its scripts running. */
export async function signInStaff(page: Page, email: string, path?: string) {
  await signInSample(page, email, path);
  await hydrated(page);
}

/** Skips a test that needs the seeded ADMIN (password and authenticator from the seed output). */
export function skipWithoutAdmin() {
  const secret = adminTotpSecret();
  test.skip(
    !secret || !ADMIN_PASSWORD,
    'Needs SEED_ADMIN_PASSWORD and the admin authenticator in E2E_SEED_OUTPUT.',
  );
  return secret ?? '';
}

/** The seeded ADMIN: password, then a fresh authenticator code. */
export async function signInAdmin(page: Page, secret: string, path: string) {
  await open(page, `/sign-in?callbackUrl=${encodeURIComponent(path)}`);
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const code = page.getByLabel('6-digit code');
  await code.waitFor({ timeout: 30_000 });
  await code.fill(await freshTotp(secret));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  await hydrated(page);
}

/** A campaign's or coupon's row (from lg) or card (below lg) by its link text. */
export function itemFor(page: Page, testInfo: TestInfo, name: string | RegExp) {
  // Cards are a `ul`; "On the site now" lists its slides in an `ol` and its lines (a hidden
  // campaign's title is a link) in a card's `ul`, so its articles are left out.
  const scope = isPhone(testInfo)
    ? page.locator('main ul:not(article ul) > li')
    : page.getByRole('row');
  return scope
    .filter({ has: page.getByRole('link', { name, exact: typeof name === 'string' }) })
    .filter({ visible: true })
    .first();
}
