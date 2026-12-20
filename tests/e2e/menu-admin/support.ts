import type { Page, TestInfo } from '@playwright/test';
import {
  expect,
  hydrated,
  signInAdmin,
  signInStaff,
  skipWithoutAdmin,
  test,
} from '../promotions/support';

export { expect, hydrated, signInAdmin, signInStaff, skipWithoutAdmin, test };

/** The menu projects: `menu-375`, `menu-1024`, `menu-1440`, `menu-flows-1440`. */
export const isPhone = (testInfo: TestInfo) => testInfo.project.name.endsWith('-375');

/** A dish's row (from lg) or card (below lg) by its name. */
export function dishItem(page: Page, testInfo: TestInfo, name: string) {
  const scope = isPhone(testInfo)
    ? page.locator('main section[aria-label="Dishes"] ul > li')
    : page.getByRole('row');
  return scope
    .filter({ has: page.getByRole('link', { name, exact: true }) })
    .filter({ visible: true })
    .first();
}

/** The dish's page from the list, through its name. */
export async function openDish(page: Page, testInfo: TestInfo, name: string) {
  await dishItem(page, testInfo, name).getByRole('link', { name, exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/menu\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible({ timeout: 20_000 });
  await hydrated(page);
}
